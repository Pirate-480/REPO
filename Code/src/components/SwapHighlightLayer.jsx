import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";

// Slot A / slot B colors — distinct from both the swarm color palette and
// the white "selected" highlight color (engine/swarmColors.js), so a
// swap-in-progress highlight can never be mistaken for a normal selection.
const SLOT_COLORS = ["#00FFD0", "#FF3DF5"];

// Temporary on-map highlight for the two UAVs currently chosen in the
// inter-swarm swap dialog (PRD SWM-005/US-CMD-04 — "both UAVs highlighted
// in distinct colours... before an inter-swarm swap executes"). A fully
// isolated overlay (own entities, no interaction handlers, no shared
// ENTITY_PREFIX) — AircraftLayer.jsx is not touched, so this can never
// affect normal UAV rendering, clustering, or the existing selection
// highlight. Inherently temporary: a slot's entity exists only while
// `highlightIds[slot]` is non-null, so it disappears the instant the
// dialog closes/cancels/succeeds (App.jsx resets highlightIds when
// SwapPanel unmounts) or a dropdown selection changes.
export default function SwapHighlightLayer({ viewer, subscribe, highlightIds }) {
  const entitiesRef = useRef([null, null]);
  const idsRef = useRef(highlightIds);
  idsRef.current = highlightIds;

  useEffect(() => {
    if (!viewer) return undefined;

    const removeSlot = (i) => {
      if (entitiesRef.current[i]) {
        viewer.entities.remove(entitiesRef.current[i]);
        entitiesRef.current[i] = null;
      }
    };

    const ensureSlot = (i, cartesian) => {
      if (!entitiesRef.current[i]) {
        entitiesRef.current[i] = viewer.entities.add({
          position: cartesian,
          point: {
            pixelSize: 26,
            color: Cesium.Color.TRANSPARENT,
            outlineColor: Cesium.Color.fromCssColorString(SLOT_COLORS[i]),
            outlineWidth: 3,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
      }
      return entitiesRef.current[i];
    };

    const onTick = (fleet) => {
      const ids = idsRef.current;
      [0, 1].forEach((i) => {
        const id = ids?.[i];
        if (!id) {
          removeSlot(i);
          return;
        }
        const ac = fleet.find((a) => a.id === id);
        if (!ac) {
          removeSlot(i);
          return;
        }
        const cartesian = latLngToCartesian([ac.lat, ac.lon], ac.alt);
        const entity = ensureSlot(i, cartesian);
        entity.position.setValue(cartesian);
      });
    };

    const unsubscribe = subscribe(onTick);
    return () => {
      unsubscribe();
      removeSlot(0);
      removeSlot(1);
    };
  }, [viewer, subscribe]);

  return null;
}
