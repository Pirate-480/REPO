import math
import random
import numpy as np

class RTree3D:
    """3B Arama uzayında node-id <-> grid hücresi eşlemesi (hashing) için optimize edilmiş sınıf."""
    def __init__(self, start, lowerLimit, upperLimit, resolution=10.0):
        self.vertices = dict()
        self.edges = []
        self.start = start
        self.lowerLimit = lowerLimit
        self.resolution = resolution
        self.dimension = 3
        self.num_cells = [0] * self.dimension

        for idx in range(self.dimension):
            self.num_cells[idx] = int(np.ceil((upperLimit[idx] - lowerLimit[idx]) / resolution))

        vertex_id = self.real_world_to_node_id(start)
        self.vertices[vertex_id] = []

    def add_vertex(self, vertex):
        vertex_id = self.real_world_to_node_id(vertex)
        if vertex_id not in self.vertices:
            self.vertices[vertex_id] = []
        return vertex_id

    def add_edge(self, v, x):
        if (v, x) not in self.edges:
            self.edges.append((v, x))
        if x not in self.vertices[v]:
            self.vertices[v].append(x)
        if v not in self.vertices[x]:
            self.vertices[x].append(v)

    def real_coords_to_grid_coord(self, real_coord):
        coord = [0] * self.dimension
        for i in range(self.dimension):
            val = real_coord[i]
            if math.isnan(val) or math.isinf(val):
                val = self.lowerLimit[i]

            clamped_val = max(self.lowerLimit[i], min(val, self.lowerLimit[i] + self.num_cells[i] * self.resolution - 1e-3))
            coord[i] = int(np.around((clamped_val - self.lowerLimit[i]) / self.resolution))
        return coord

    def grid_coordinate_to_node_id(self, coord):
        product_y_z = self.num_cells[1] * self.num_cells[2]
        nodeId = coord[0] * product_y_z + coord[1] * self.num_cells[2] + coord[2]
        return int(nodeId)

    def real_world_to_node_id(self, real_coord):
        return self.grid_coordinate_to_node_id(self.real_coords_to_grid_coord(real_coord))


class IBITStar3D:
    def __init__(self, start, goal, terrain_map, randArea, max_z=500.0, eta=2.0, maxIter=100,
                 resolution=10.0, n_samples_init=250, n_samples_batch=250, r_sp=50.0,
                 v_cruise=3.0, v_heuristic=4.0, energy_params=None,
                 turn_penalty_coeff=0.0, heuristic_scale=0.85, r_sp_z=None,
                 z_window=150.0, cruise_sample_prob=0.25, cruise_margin=30.0,
                 max_altitude=None):
        self.start = [float(x) for x in start]
        self.goal = [float(x) for x in goal]
        self.min_rand = randArea[0]
        self.max_rand = randArea[1]
        self.max_z = max_z
        self.max_iIter = maxIter
        self.terrain_map = terrain_map

        # --- YENI: Mutlak irtifa tavani (flight ceiling) ---
        # max_z zaten arama uzayinin (RTree3D) dikey ust siniriydi, ama bu sadece
        # "grid'in nereye kadar uzandigini" belirliyordu; ornekleme fonksiyonlari
        # (sample_free_space, informed_sparse_sample) z'yi kendi mantiklarina gore
        # (yerel terrain + z_window veya global_cruise_alt + z_window) uretiyordu ve
        # bu deger max_z'nin cok altinda kalabiliyordu -> yani max_z pratikte "irtifa
        # limiti" olarak calismiyordu. max_altitude verilirse, bu artik ayni koordinat
        # sisteminde (terrain yukseklikleriyle ayni Z) SERT bir tavan olarak uygulanir:
        # hem sample_free_space hem informed_sparse_sample uretilen z'yi bu degere
        # clamp eder, hem de global_cruise_alt bu tavani asamaz.
        self.max_altitude = float(max_altitude) if max_altitude is not None else None

        # Yönetilebilir Parametreler
        self.n_samples_init = n_samples_init
        self.n_samples_batch = n_samples_batch
        self.r_sp = r_sp
        # r_sp sadece x,y duzleminde seyreklik kontrolu yapiyordu; z ekseni icin
        # ayri (daha gevsek) bir tolerans tanimliyoruz ki dikey eksende ornekler
        # ust uste yigilip irtifa zikzagina yol acmasin.
        self.r_sp_z = r_sp_z if r_sp_z is not None else max(r_sp * 0.6, 10.0)
        self.v_cruise = v_cruise
        self.v_heuristic = v_heuristic  # NOT: artik heuristic'te kullanilmiyor (asagida aciklama var), geriye donuk uyumluluk icin tutuluyor.

        # --- YENI: Donus (turn) cezasi ---
        # Enerji modeli sadece mesafe/hiz uzerinden hesaplaniyordu, keskin donuslere
        # herhangi bir maliyet eklemiyordu. Bu da IBIT*'in zikzak/anlamsiz hareketler
        # secmesine yol aciyordu. turn_penalty_coeff > 0 verilerek, bir dugumun
        # ebeveyninden gelen yon ile bir sonraki hedefe giden yon arasindaki acinin
        # karesiyle orantili ek maliyet uygulaniyor.
        self.turn_penalty_coeff = turn_penalty_coeff

        # --- YENI: Heuristic tutarliligi ---
        # Eskiden heuristic v_heuristic (orn. 4 m/s) ile, gercek edge maliyeti ise
        # v_cruise (orn. 40 m/s) ile hesaplaniyordu. Guc modeli hiza dogrusal
        # olmayan bagli oldugu icin bu iki deger olceklenebilir degildi ve heuristic
        # tutarsiz/yaniltici oluyordu. Artik heuristic, gercek maliyet fonksiyonuyla
        # AYNI hiz modelini (v_cruise) kullaniyor ve dusuk bir olcek (heuristic_scale < 1)
        # ile "iyimser" (alt sinir) tutuluyor.
        self.heuristic_scale = heuristic_scale

        # --- YENI: "yukselip duz gec" alternatifini arama uzayina dahil etmek ---
        # sample_free_space eskiden HER noktayi, o noktanin TAM ALTINDAKI yerel arazi
        # yuksekligine gore dar bir bant (+150m) icinde orekliyordu. Bu, ucagin butun
        # sira daglarin uzerinden yuksekten duz gecmesini FIZIKSEL OLARAK IMKANSIZ
        # kiliyordu (boyle bir nokta hicbir zaman aday olarak uretilmiyordu), bu yuzden
        # planlayici zorunlu olarak tepeler arasinda alcaktan dolanmak zorunda kaliyordu.
        # Simdi belirli bir olasilikla (cruise_sample_prob), yerel terrain'e degil,
        # HARITADAKI EN YUKSEK TEPEYE gore sabit bir "cruise irtifa bandi"ndan da
        # ornekleniyor. Boylece IBIT*, gercekten iki stratejiyi (alcak dolanma vs.
        # yuksek-duz-gecis) enerji maliyeti uzerinden KARSILASTIRIP daha ucuz olani
        # secebiliyor; artik "yukseklik" secenegi hic denenmeden elenmiyor.
        self.z_window = z_window
        self.cruise_sample_prob = cruise_sample_prob
        try:
            global_max_terrain = float(np.max(self.terrain_map.z_matrix))
        except Exception:
            global_max_terrain = max(self.start[2], self.goal[2])
        self.global_cruise_alt = min(
            global_max_terrain + self.terrain_map.clearance_margin + cruise_margin,
            max_z - 1.0
        )
        # max_altitude tavani varsa cruise irtifasi bunu asamaz (biraz pay birakarak,
        # aksi halde cruise bandinin ust ucu tavanin tam ustune denk gelip her ornek
        # asagida clamp edilerek "bant" yerine tek bir duz cizgiye sikisabilir).
        if self.max_altitude is not None:
            self.global_cruise_alt = min(self.global_cruise_alt, self.max_altitude - 1.0)

        # Enerji Modeli Katsayıları
        default_params = {'mass': 1.5, 'g': 9.81, 'c_parasitic': 0.05, 'c_induced': 15.0, 'c_climb_extra': 3.0}
        self.ep = energy_params if energy_params else default_params

        self.startId = None
        self.goalId = None

        self.vertex_queue = []
        self.edge_queue = []
        self.samples = dict()
        self.g_scores = dict()
        self.f_scores = dict()
        self.nodes = dict()
        self.r = float('inf')
        self.eta = eta

        self.coords = dict()

        lowerLimit = [self.terrain_map.utm_left, self.terrain_map.utm_bottom, 0.0]
        upperLimit = [self.terrain_map.utm_right, self.terrain_map.utm_top, max_z]
        self.tree = RTree3D(start=self.start, lowerLimit=lowerLimit, upperLimit=upperLimit, resolution=resolution)

    def _register(self, coord):
        coord = [float(coord[0]), float(coord[1]), float(coord[2])]
        nid = self.tree.real_world_to_node_id(coord)
        if nid not in self.coords:
            self.coords[nid] = coord
        return nid

    def get_coord(self, nid):
        return self.coords[nid]

    def add_vertex(self, coord):
        nid = self._register(coord)
        self.tree.add_vertex(coord)
        return nid

    def calculate_energy_between_coords(self, c1, c2, v_cruise_loc=None):
        v_active = v_cruise_loc if v_cruise_loc is not None else self.v_cruise

        dx = c2[0] - c1[0]
        dy = c2[1] - c1[1]
        dz = c2[2] - c1[2]

        dist_h = math.hypot(dx, dy)
        dist_3d = math.sqrt(dx**2 + dy**2 + dz**2)

        if dist_3d < 1e-3:
            return 0.0

        t_travel = dist_3d / v_active
        v_h = dist_h / t_travel if t_travel > 1e-6 else 0.0
        v_z = dz / t_travel if t_travel > 1e-6 else 0.0

        v_h_safe = max(v_h, 0.5)
        p_induced = self.ep['c_induced'] / v_h_safe
        p_blade = self.ep['mass'] * self.ep['g'] * max(v_z, 0.0)
        p_vertical_extra = self.ep['c_climb_extra'] * (v_z ** 2)
        p_parasitic = self.ep['c_parasitic'] * (v_h ** 3)

        p_total = p_blade + p_induced + p_parasitic + p_vertical_extra
        return float(p_total * t_travel)

    def _turn_penalty(self, vid, xid):
        """vid'in mevcut ebeveyninden gelen yon ile vid->xid yonu arasindaki
        aciya (radyan) bagli, karesel ek maliyet. Ebeveyn yoksa (start dugumu vb.)
        veya kenarlardan biri sifir uzunluktaysa ceza uygulanmaz."""
        if self.turn_penalty_coeff <= 0.0:
            return 0.0

        parent_v = self.nodes.get(vid)
        if parent_v is None:
            return 0.0

        p_prev = np.array(self.get_coord(parent_v))
        p_curr = np.array(self.get_coord(vid))
        p_next = np.array(self.get_coord(xid))

        v1 = p_curr - p_prev
        v2 = p_next - p_curr
        n1 = np.linalg.norm(v1)
        n2 = np.linalg.norm(v2)
        if n1 < 1e-6 or n2 < 1e-6:
            return 0.0

        cos_theta = np.clip(np.dot(v1, v2) / (n1 * n2), -1.0, 1.0)
        turn_angle = math.acos(cos_theta)  # 0 = duz devam, pi = tam geri donus
        return self.turn_penalty_coeff * (turn_angle ** 2)

    def compute_distance_cost(self, vid, xid):
        base_cost = self.calculate_energy_between_coords(self.get_coord(vid), self.get_coord(xid))
        return base_cost + self._turn_penalty(vid, xid)

    def compute_heuristic_cost(self, start_id, goal_id):
        # Gercek maliyetle ayni hiz modelini (v_cruise) kullanip, heuristic_scale (<1)
        # ile carparak iyimser/tutarli bir alt sinir elde ediyoruz. Boylece informed
        # sampling elipsoidi (cMin/cMax orani) ve best-edge secimleri gercek maliyetle
        # tutarli kalir.
        raw = self.calculate_energy_between_coords(self.get_coord(start_id), self.get_coord(goal_id), v_cruise_loc=self.v_cruise)
        return raw * self.heuristic_scale

    def rrt_seed_initial_solution(self):
        tree_nodes = [np.array(self.start)]
        parents = {0: None}
        step_size = (self.terrain_map.utm_right - self.terrain_map.utm_left) * 0.05
        max_steps = 1000
        path_found = False
        goal_idx = -1

        for _ in range(max_steps):
            rnd = np.array(self.sample_free_space())
            if random.random() < 0.2:
                rnd = np.array(self.goal)

            dists = [np.linalg.norm(node - rnd) for node in tree_nodes]
            nearest_idx = int(np.argmin(dists))
            nearest_node = tree_nodes[nearest_idx]

            direction = rnd - nearest_node
            dist = np.linalg.norm(direction)
            if dist > step_size:
                direction = (direction / dist) * step_size
            new_node = nearest_node + direction

            if self.terrain_map.line_of_sight_3d(nearest_node, new_node) and self.terrain_map.check_climb_rate(nearest_node, new_node):
                tree_nodes.append(new_node)
                new_idx = len(tree_nodes) - 1
                parents[new_idx] = nearest_idx

                if np.linalg.norm(new_node - np.array(self.goal)) <= step_size:
                    if self.terrain_map.line_of_sight_3d(new_node, self.goal):
                        tree_nodes.append(np.array(self.goal))
                        goal_idx = len(tree_nodes) - 1
                        parents[goal_idx] = new_idx
                        path_found = True
                        break

        if path_found:
            curr = goal_idx
            path_coords = []
            while curr is not None:
                path_coords.append(tree_nodes[curr])
                curr = parents[curr]
            path_coords = path_coords[::-1]

            cost = 0
            for i in range(len(path_coords) - 1):
                n1 = path_coords[i]
                n2 = path_coords[i + 1]
                id1 = self.add_vertex(n1)
                id2 = self.add_vertex(n2)
                self.tree.add_edge(id1, id2)

                step_energy = self.calculate_energy_between_coords(n1, n2)
                cost += step_energy

                self.g_scores[id2] = self.g_scores.get(id1, 0) + step_energy
                self.nodes[id2] = id1

                if id1 not in self.vertex_queue: self.vertex_queue.append(id1)
                if id2 not in self.vertex_queue: self.vertex_queue.append(id2)
            return cost
        return float('inf')

    def setup_planning(self):
        self.startId = self.add_vertex(self.start)
        self.goalId = self._register(self.goal)

        self.samples[self.goalId] = self.goal
        self.g_scores[self.startId] = 0
        self.f_scores[self.startId] = self.compute_heuristic_cost(self.startId, self.goalId)
        self.g_scores[self.goalId] = float('inf')
        self.f_scores[self.goalId] = 0

        seeded_cost = self.rrt_seed_initial_solution()
        cBest = min(self.g_scores.get(self.goalId, float('inf')), seeded_cost)
        self.g_scores[self.goalId] = cBest

        # cMin artik compute_heuristic_cost ile AYNI (v_cruise + heuristic_scale) modelini
        # kullaniyor, boylece cBest ile ayni birim/olcekte kaliyor (informed sampling
        # elipsoidi cMin/cMax oranina dayandigi icin bu tutarlilik onemli).
        cMin = self.compute_heuristic_cost(self.startId, self.goalId)
        xCenter = np.array([[(self.start[0] + self.goal[0]) / 2.0],
                            [(self.start[1] + self.goal[1]) / 2.0],
                            [(self.start[2] + self.goal[2]) / 2.0]])

        dir_vec = np.array(self.goal) - np.array(self.start)
        dir_vec /= np.linalg.norm(dir_vec)
        v_dummy = np.array([0.0, 0.0, 1.0]) if abs(dir_vec[2]) < 0.9 else np.array([0.0, 1.0, 0.0])
        u_vec = np.cross(dir_vec, v_dummy)
        u_vec /= np.linalg.norm(u_vec)
        w_vec = np.cross(dir_vec, u_vec)
        C = np.column_stack((dir_vec, u_vec, w_vec))

        self.samples.update(self.informed_sparse_sample(self.n_samples_init, cBest, cMin, xCenter, C, r_sp=self.r_sp))
        return cMin, xCenter, C, cBest

    def update_radius(self, cBest, cMin, n_samples):
        if cBest == float('inf'):
            self.r = self.eta * (self.terrain_map.utm_right - self.terrain_map.utm_left) * 0.2
            return
        n = max(n_samples, 1)
        r_x = (self.terrain_map.utm_right - self.terrain_map.utm_left) * 0.15
        base = self.eta * (r_x / math.pow(n, 1.0/3.0))
        self.r = float(np.clip(base, (self.terrain_map.utm_right - self.terrain_map.utm_left)*0.02, (self.terrain_map.utm_right - self.terrain_map.utm_left)*0.3))

    def setup_sample(self, iterations, foundGoal, cMin, xCenter, C, cBest):
        if len(self.vertex_queue) == 0 and len(self.edge_queue) == 0:
            print(f"Batch İterasyonu: {iterations}, Mevcut En İyi Enerji Maliyeti: {cBest:.2f} J")
            if iterations != 0:
                m = self.n_samples_batch
                if foundGoal:
                    self.samples = dict()
                    self.samples[self.goalId] = self.goal
                cBest = self.g_scores[self.goalId]
                self.samples.update(self.informed_sparse_sample(m, cBest, cMin, xCenter, C, r_sp=self.r_sp))

            self.update_radius(cBest, cMin, len(self.samples) + len(self.tree.vertices))

            for nid in self.tree.vertices.keys():
                if nid not in self.vertex_queue:
                    self.vertex_queue.append(nid)
        return cBest

    def plan(self):
        cMin, xCenter, C, cBest = self.setup_planning()
        self.update_radius(cBest, cMin, len(self.samples) + len(self.tree.vertices))
        iterations = 0
        foundGoal = cBest < float('inf')

        while iterations < self.max_iIter:
            cBest = self.setup_sample(iterations, foundGoal, cMin, xCenter, C, cBest)

            while self.best_vertex_queue_value() <= self.best_edge_queue_value():
                if len(self.vertex_queue) == 0:
                    break
                self.expand_vertex(self.best_in_vertex_queue())

            if len(self.edge_queue) == 0:
                iterations += 1
                continue

            bestEdge = self.best_in_edge_queue()
            self.edge_queue.remove(bestEdge)

            v, x = bestEdge[0], bestEdge[1]
            parent_v = self.nodes.get(v)
            if parent_v is not None:
                if self.terrain_map.line_of_sight_3d(self.get_coord(parent_v), self.get_coord(x)):
                    if (self.g_scores[parent_v] + self.compute_distance_cost(parent_v, x)) < (self.g_scores[v] + self.compute_distance_cost(v, x)):
                        bestEdge = (parent_v, x)

            estimatedCostOfVertex = self.g_scores[bestEdge[0]] + self.compute_distance_cost(bestEdge[0], bestEdge[1]) + self.compute_heuristic_cost(bestEdge[1], self.goalId)

            if estimatedCostOfVertex < self.g_scores.get(self.goalId, float('inf')):
                if self.terrain_map.line_of_sight_3d(self.get_coord(bestEdge[0]), self.get_coord(bestEdge[1])):
                    eid_coord_id = self._register(self.get_coord(bestEdge[1]))
                    bestEdge = (bestEdge[0], eid_coord_id)

                    if bestEdge[1] not in self.tree.vertices.keys():
                        eid = self.add_vertex(self.get_coord(bestEdge[1]))
                        self.vertex_queue.append(eid)
                        self.samples.pop(bestEdge[1], None)
                    else:
                        eid = bestEdge[1]

                    self.tree.add_edge(bestEdge[0], bestEdge[1])
                    g_score = self.g_scores[bestEdge[0]] + self.compute_distance_cost(bestEdge[0], bestEdge[1])

                    if g_score < self.g_scores.get(bestEdge[1], float('inf')):
                        self.g_scores[bestEdge[1]] = g_score
                        self.f_scores[bestEdge[1]] = g_score + self.compute_heuristic_cost(bestEdge[1], self.goalId)
                        self.nodes[bestEdge[1]] = bestEdge[0]
                        self.update_graph()

                    if eid == self.goalId or self.compute_distance_cost(eid, self.goalId) < (cMin * 0.01):
                        if not foundGoal: print("[3D IBIT*] Hedefe enerji koridoruyla ulaşıldı!")
                        foundGoal = True

                    self.remove_queue(bestEdge)
            else:
                self.edge_queue = []
                self.vertex_queue = []

            iterations += 1

        return self.find_final_path()

    def find_final_path(self):
        plan = [self.goal]
        currId = self.goalId
        while currId != self.startId:
            if currId not in self.nodes:
                return []
            plan.append(self.get_coord(currId))
            currId = self.nodes[currId]
        plan.append(self.start)
        return plan[::-1]

    def remove_queue(self, bestEdge):
        self.edge_queue = [
            edge for edge in self.edge_queue
            if not (edge[1] == bestEdge[1] and
                    (self.g_scores.get(edge[0], float('inf')) + self.compute_distance_cost(edge[0], bestEdge[1])) >= self.g_scores.get(self.goalId, float('inf')))
        ]

    def informed_sparse_sample(self, m, cMax, cMin, xCenter, C, r_sp=50.0, nf=5):
        samples = dict()
        new_batch_coords = []

        for i in range(m + 1):
            temp_sample = None
            for attempt in range(nf):
                if cMax < float('inf') and cMax > cMin:
                    r_x = (self.terrain_map.utm_right - self.terrain_map.utm_left) * 0.4
                    r_yz = r_x * math.sqrt(max(1.0 - (cMin/cMax)**2, 0.1))
                    L = np.diag([r_x, r_yz, r_yz])
                    xBall = self.sample_unit_sphere_3d()
                    rnd = np.dot(np.dot(C, L), xBall) + xCenter
                    rnd = [float(rnd[0, 0]), float(rnd[1, 0]), float(rnd[2, 0])]
                    # YENI: elipsoid ornekleme sample_free_space'i kullanmiyor, o yuzden
                    # max_altitude clamp'i burada ayrica uygulanmali -- aksi halde
                    # "informed" faz (cozum bulunduktan sonraki daraltilmis arama)
                    # tavanin ustunde nokta uretmeye devam edebilirdi.
                    if self.max_altitude is not None:
                        rnd[2] = min(rnd[2], self.max_altitude)
                else:
                    rnd = self.sample_free_space()

                if self.terrain_map.is_colliding(rnd[0], rnd[1], rnd[2]):
                    continue

                is_sparse = True
                if r_sp > 0.1:
                    for s_coord in new_batch_coords:
                        # YENI: sadece x,y degil, z ekseni de (daha gevsek toleransla)
                        # kontrol ediliyor. Eskiden sadece yatay mesafeye bakildigi icin
                        # ayni x,y'de cok farkli irtifalarda ornekler kumelenip dikey
                        # zikzaga yol acabiliyordu.
                        dist_xy = math.hypot(s_coord[0] - rnd[0], s_coord[1] - rnd[1])
                        dist_z = abs(s_coord[2] - rnd[2])
                        if dist_xy < r_sp and dist_z < self.r_sp_z:
                            is_sparse = False
                            break
                if is_sparse:
                    temp_sample = rnd
                    break

            if temp_sample is None:
                continue

            new_batch_coords.append(temp_sample)
            random_id = self._register(temp_sample)
            samples[random_id] = temp_sample
        return samples

    @staticmethod
    def sample_unit_sphere_3d():
        phi = random.uniform(0, 2 * math.pi)
        costheta = random.uniform(-1, 1)
        u = random.random()
        theta = math.acos(costheta)
        r = u ** (1.0 / 3.0)
        return np.array([[r * math.sin(theta) * math.cos(phi)],
                         [r * math.sin(theta) * math.sin(phi)],
                         [r * math.cos(theta)]])

    def sample_free_space(self):
        x = random.uniform(self.terrain_map.utm_left, self.terrain_map.utm_right)
        y = random.uniform(self.terrain_map.utm_bottom, self.terrain_map.utm_top)
        min_z = self.terrain_map.get_height(x, y)
        if min_z == float('inf') or math.isnan(min_z):
            min_z = 0.0
        z_floor = min_z + self.terrain_map.clearance_margin

        if random.random() < self.cruise_sample_prob:
            # YENI: yerel terrain'e gore degil, global "cruise" irtifa bandina gore
            # ornekle -> yuksekten-duz-gecis adaylari da arama uzayina girsin.
            z_lo = max(z_floor, self.global_cruise_alt - self.z_window)
            z_hi = max(z_lo + 1.0, self.global_cruise_alt)
            z = random.uniform(z_lo, z_hi)
        else:
            z_hi = z_floor + self.z_window
            if self.max_altitude is not None:
                z_hi = min(z_hi, self.max_altitude)
            z = random.uniform(z_floor, max(z_hi, z_floor + 1.0))

        # YENI: mutlak irtifa tavani -- her iki dal icin de son bir guvenlik clamp'i.
        if self.max_altitude is not None:
            z = min(z, self.max_altitude)
        return [x, y, z]

    def best_vertex_queue_value(self):
        if not self.vertex_queue: return float('inf')
        return min([self.g_scores.get(v, float('inf')) + self.compute_heuristic_cost(v, self.goalId) for v in self.vertex_queue])

    def best_edge_queue_value(self):
        if not self.edge_queue: return float('inf')
        return min([self.g_scores.get(e[0], float('inf')) + self.compute_distance_cost(e[0], e[1]) + self.compute_heuristic_cost(e[1], self.goalId) for e in self.edge_queue])

    def best_in_vertex_queue(self):
        return min(self.vertex_queue, key=lambda v: self.g_scores.get(v, float('inf')) + self.compute_heuristic_cost(v, self.goalId))

    def best_in_edge_queue(self):
        return min(self.edge_queue, key=lambda e: self.g_scores.get(e[0], float('inf')) + self.compute_distance_cost(e[0], e[1]) + self.compute_heuristic_cost(e[1], self.goalId))

    def expand_vertex(self, vid):
        self.vertex_queue.remove(vid)
        currCoord = np.array(self.get_coord(vid))
        g_vid = self.g_scores.get(vid, float('inf'))

        neighbors = [(sid, np.array(s_coord)) for sid, s_coord in self.samples.items()
                     if np.linalg.norm(np.array(s_coord) - currCoord) <= self.r and sid != vid]

        for sid, s_coord in neighbors:
            estimated_f_score = g_vid + self.compute_distance_cost(vid, sid) + self.compute_heuristic_cost(sid, self.goalId)
            if estimated_f_score < self.g_scores.get(self.goalId, float('inf')):
                self.edge_queue.append((vid, sid))

        self.add_vertex_to_edge_queue(vid, currCoord, g_vid)

    def add_vertex_to_edge_queue(self, vid, currCoord, g_vid):
        for v in self.tree.vertices.keys():
            if v != vid and (v, vid) not in self.edge_queue and (vid, v) not in self.edge_queue:
                if np.linalg.norm(currCoord - np.array(self.get_coord(v))) <= self.r:
                    dist_v_sid = self.compute_distance_cost(vid, v)
                    estimated_f_score = g_vid + dist_v_sid + self.compute_heuristic_cost(v, self.goalId)
                    if (estimated_f_score < self.g_scores.get(self.goalId, float('inf')) and (g_vid + dist_v_sid) < self.g_scores.get(v, float('inf'))):
                        self.edge_queue.append((vid, v))

    def update_graph(self):
        closedSet = []
        openSet = [self.startId]

        while openSet:
            currId = min(openSet, key=lambda x: self.f_scores.get(x, float('inf')))
            openSet.remove(currId)

            if currId == self.goalId: break
            if currId not in closedSet: closedSet.append(currId)

            for successor in self.tree.vertices.get(currId, []):
                if successor in closedSet: continue
                g_score = self.g_scores[currId] + self.compute_distance_cost(currId, successor)

                if successor not in openSet:
                    openSet.append(successor)
                elif g_score >= self.g_scores.get(successor, float('inf')):
                    continue

                self.g_scores[successor] = g_score
                self.f_scores[successor] = g_score + self.compute_heuristic_cost(successor, self.goalId)
                self.nodes[successor] = currId