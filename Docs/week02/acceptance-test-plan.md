# Acceptance Test Plan — Week 2

Verification steps for parent issue #27's exit criteria and each sub-issue's (#28–#30) stated acceptance criteria, cross-referenced against the PRD's own test areas (§14.2) where applicable. Week 2 still has no live simulator — all scenarios use the mock `stepFleet` data. This is a test **procedure**; see [`week02-signoff.md`](week02-signoff.md) for what was actually run this session and the results.

## Exit Criteria (Issue #27)

| Criterion | Test |
|---|---|
| Formation commands functional | Select 2+ UAVs from one swarm; confirm the Formation panel shows all 5 formation buttons; command each in turn; confirm followers visibly converge on the leader's formation slot without teleporting. |
| Mouse position/DTED readout functional | Move the mouse over the map; confirm lat/lon update live in the lower-left readout; confirm DTED always reads "unavailable" (never a fabricated number). |
| Dive trajectory preview functional | Select exactly one UAV; toggle "Show Dive Projection"; confirm an orange dashed line + endpoint appears at roughly 25° below the UAV's heading; toggle off; confirm it's removed. |
| UAV summary/telemetry panel functional | Select exactly one UAV; confirm all seven PRD information groups render with sane values; deselect; confirm the panel reverts to its empty-selection state. |
| Inter-swarm swap functional | Open the swap dialog from the Swarms panel; pick two UAVs in different swarms; confirm the checkbox; execute; confirm `swarmId` exchanged on both and swarm counts stay correct. |
| Alarm/fault display functional | Force a UAV's fuel below threshold (or wait for natural depletion); confirm an alarm appears in its telemetry panel and a count badge appears on its swarm row. |

## Global Regression Check (cross-cutting — confirm Week 1 behavior is unaffected)

| Behavior | Test |
|---|---|
| Right-click cancel priority unchanged | For each of the 5 tools, start an interaction, right-click over empty map; confirm cancel-in-progress-first, then object-hit-test, then fallback-to-Select-and-clear-selection, exactly as in Week 1. *(Not independently re-verified live this session — see [`week02-signoff.md`](week02-signoff.md) §5 for why; recommend a manual pass before final sign-off.)* |
| Middle-click direct-to-point / middle-double-click menu unchanged | With a UAV selected, middle-click a map point; confirm it still redirects the selection's orbit centre. Middle-double-click; confirm the context menu still offers Go to Point / Define Target / Define Marker / Cancel. |
| Select tool / circular drag-select unchanged | Left-click a UAV; left-drag a circular region around multiple UAVs; confirm both selection paths still work and both correctly drive the new Formation/Telemetry panels. |
| Ruler / Target / Draw tools unchanged | Run one quick pass of each tool (a linear measurement, a target placement, a route draw) to confirm none regressed. |
| Expander / Timeline unchanged | Open and close the Expander panel; confirm it still doesn't disrupt map or tool state. |

## #28 — Formation Commands and Mouse Position

- Selecting fewer than 2 UAVs, or UAVs spanning more than one swarm, shows the correct rejection message in the Formation panel and no formation buttons are commandable.
- Selecting 2+ UAVs from one swarm shows all 5 formation buttons and the swarm's name.
- Commanding a formation sets a deterministic leader (first ascending-id member on first command; same leader retained on re-command if still present).
- Followers visibly ease into their target offset over several seconds — never an instant jump — and hold the formation stably afterward.
- "Break formation" returns followers to independent orbital motion.
- The uninvolved swarm is never affected by another swarm's formation command.
- Mouse readout shows "off map" (not stale coordinates) when the cursor leaves the globe.
- Dive projection is isolated: toggling it on/off does not interfere with any drawing tool's in-progress state.

## #29 — UAV Summary and Telemetry Panel

- All fields (swarm, speed, altitude, position, fuel, flight time, range, wind, distance-to-home, reference dropdown + distance/ETA, centre of gravity, freshness, alarms/faults) render with plausible values for a selected UAV.
- Fuel, range, wind, and centre-of-gravity fields are labeled "(simulated)" — never presented as verified/live data.
- Changing the reference dropdown recalculates distance/ETA correctly (Home vs. a saved Target).
- Centre UAV flies the camera to the selected UAV without resetting map style, other entities, or panel state.
- Camera panel (Week 1) continues to track the selected UAV correctly alongside the new telemetry panel.

## #30 — Inter-Swarm UAV Switching and Alarm/Fault Display

- Swap dialog defaults are sane (two different UAVs pre-selected where possible); validation blocks: same UAV twice, same swarm, or an unconfirmed checkbox.
- A successful swap: exchanges `swarmId` on exactly the two chosen UAVs, updates `SwarmSummary` counts correctly, shows a confirming toast, closes the dialog.
- A swap affecting a swarm with an active formation clears that formation rather than leaving stale membership.
- Forcing low fuel produces a `WARNING` alarm below 15% and a `CRITICAL` alarm below 5%, each with a human-readable message.
- The swarm-row alert badge shows the correct count and the worst active severity's color.

## Out of Scope — Do Not Test This Week

Per [`implementation-plan.md`](implementation-plan.md)'s explicit non-goals: WebSocket/live telemetry, the Immediate Dive **command** and its confirmation pop-up (only the standing preview exists), the full mission-command set, timeline task assignment, and 250-UAV/bulk-cancellation performance testing. These belong to Weeks 3–5 and should not block Week 2 sign-off.

## Known Gaps to Re-Test Once Fixed (see `requirements-traceability.md`)

- Swarm centre-of-mass display — not built, nothing to test yet.
- Reference dropdown should eventually include Markers, not just Targets.
- Swap's colour highlighting should eventually appear on the map, not only inside the dialog.
