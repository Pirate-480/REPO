import { useEffect, useState } from "react";
import { sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";

export function useTerrainHeight(viewer, coordinate) {
  const latitude = Number(coordinate?.[0]);
  const longitude = Number(coordinate?.[1]);
  const [sample, setSample] = useState(null);

  useEffect(() => {
    if (!viewer || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      setSample(null);
      return undefined;
    }
    let current = true;
    setSample({
      status: TERRAIN_SAMPLE_STATUS.PENDING,
      reason: "TERRAIN_SAMPLE_PENDING",
      coordinate: [latitude, longitude],
    });
    sampleTerrainHeight(viewer, [latitude, longitude]).then(result => {
      if (current) setSample(result);
    });
    return () => { current = false; };
  }, [viewer, latitude, longitude]);

  return sample;
}
