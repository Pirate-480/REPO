"""10 km offline macro-cell rehberi; rota degil, dar koridor onerir."""
from __future__ import annotations
import heapq, json, math
from pathlib import Path

class MacroGuide:
    """Onceden uretilmis 10km'lik makro-hucre komsuluk grafigini bellekte tutar.

    Bu sinif "shadow mode"daki makro/portal koridor hiyerarsisinin en ust
    katmanidir: ince A* aramasindan once kaba bir koridor onerisi uretmek
    icin kullanilir, kendisi asla nihai bir ucus rotasi degildir. `adj`
    sozlugu JSON artifact'taki string anahtarlari ("x,y" formatinda) tuple
    hucre koordinatlarina cevirir ki arama sirasinda tekrar parse gerekmesin.
    """

    def __init__(self, payload: dict):
        self.cell_m=float(payload["cell_m"]); self.step=int(payload["grid_step"])
        self.graph_version=str(payload["graph_version"]); self.cost_per_m=float(payload["cost_per_m"])
        self.adj={tuple(map(int,k.split(","))): tuple(((int(e[0]),int(e[1])),float(e[2])) for e in v)
                  for k,v in payload["adjacency"].items()}
    @classmethod
    def load(cls,path,expected_graph_version=None):
        """JSON makro-artifact'ini diskten yukler.

        `expected_graph_version` verilirse, calisan resident/CSR grafigin
        surumu ile makro artifact'in uretildigi surumun eslesip eslesmedigi
        kontrol edilir; uyusmazlik sessizce yanlis koridor onerisine yol
        acabilecegi icin burada acikca hata firlatilir.
        """
        out=cls(json.loads(Path(path).read_text(encoding="utf-8")))
        if expected_graph_version and out.graph_version != expected_graph_version: raise ValueError("macro artifact graph surumu farkli")
        return out
    def path(self,start,goal):
        """Makro-hucre grafiginde start->goal icin A* ile kaba koridor bulur.

        Heuristic, hedefe Oklid mesafesini hucre boyutu (`cell_m`) ve
        birim-metre maliyetiyle (`cost_per_m`) olceklendirir; graf kucuk
        (binlerce dugum) oldugu icin performans kritik degildir, asil amac
        ince aramaya arama uzayini daraltacak bir hucre dizisi vermektir.
        Start veya goal grafikte yoksa (bolge disi) `None` doner.
        """
        if start not in self.adj or goal not in self.adj: return None
        g={start:0.}; par={}; heap=[(0.,0.,start)]; seen=set()
        while heap:
            _,cost,u=heapq.heappop(heap)
            if u in seen: continue
            seen.add(u)
            if u==goal:
                out=[u]
                while u in par: u=par[u]; out.append(u)
                return tuple(reversed(out))
            for v,w in self.adj.get(u,()):
                x=cost+w
                if x<g.get(v,math.inf):
                    g[v]=x; par[v]=u
                    h=math.hypot(v[0]-goal[0],v[1]-goal[1])*self.cell_m*self.cost_per_m
                    heapq.heappush(heap,(x+h,x,v))
        return None
