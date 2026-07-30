# Static Staging and Runway Operations

## Purpose

Ground operations are backend-owned infrastructure. A Staging Zone is an apron and parking area, not a runway. Runways, taxi nodes, hold-short lines, parking slots, and runway reservations belong to a static airport ground site.

The initial seed is TR-MARMARA-01, a configurable Marmara training base. It contains one staging apron, four parking slots, a taxi graph, HOLD-09, and runway RWY-09-27. Its project seed geometry is aligned with the application's initial aircraft telemetry anchor (40.9769, 28.8146) so aircraft, parking apron, taxi graph, and runway render in one local operating area. It is not surveyed aerodrome data; deployment must replace it with approved local data before operational use.

## Ground command flow

An aircraft must first be staged through POST /ground/aircraft/stage. The backend allocates a free static parking slot and publishes the PARKED state.

A TAXI command requires the same airport ID, the aircraft's actual static start taxi node, a valid destination node, and a finite ground speed. The backend finds the static taxi path. It publishes TAXI_OUT, then publishes HOLD_SHORT only when simulation time reaches the route completion time.

A TAKEOFF command is accepted only when each aircraft is at the selected runway hold-short node. The runway reserves sequential slots. A queued aircraft remains HOLD_SHORT until its own slot; it then publishes TAKEOFF_ROLL and, after the configured roll duration, INITIAL_CLIMB. This order uses simulation time and therefore follows pause and time-scale controls.

## API surface

- GET /ground/infrastructure returns static sites, staging aprons, taxi graph, and runways.
- GET /ground/aircraft returns backend ground states.
- POST /ground/aircraft/stage allocates a backend parking slot.
- POST /commands with TAXI or TAKEOFF drives the state machine through the existing command service and timeline replay.

The Cesium GroundInfrastructureLayer renders this backend data separately from local drawing zones. Existing user-drawn Staging Zones continue to provide fleet assignment and safe parking-layout tooling. They are not silently treated as runway infrastructure; linking a drawing to a surveyed static site remains an explicit future configuration step.

