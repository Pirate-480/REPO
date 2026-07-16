// UnitDetailsPanel regresyon testi — kullanıcı raporu: "yol planlanıp
// çizildikten sonra bir uçağa tıklayınca çöküyor". Kök neden: park hâlindeki
// (idle roster) uçaklarda fuelRangeKm/batteryMinutesRemaining alanları HİÇ YOK
// (bkz. TelemetryData.js#generateInitialAircraftData — bu alanları sadece
// backend'in telemetry-extra anketi doldurur) ve AircraftCard
// `ac.fuelRangeKm.toFixed(0)` ile TypeError fırlatıp tüm uygulamayı
// ErrorBoundary'ye düşürüyordu. Kart artık eksik alanları "—" olarak gösterir.
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import UnitDetailsPanel from "./UnitDetailsPanel.jsx";
import { generateInitialAircraftData } from "../services/TelemetryData.js";

const baseProps = {
  missions: [],
  weatherRef: { current: null },
};

describe("UnitDetailsPanel — eksik backend alanlarıyla (idle uçak) çökmeden render", () => {
  it("fuelRangeKm/batteryMinutesRemaining olmayan park uçağının kartı açılır ve Range '—' gösterir", () => {
    const ac = { ...generateInitialAircraftData(1)[0], selected: true };
    expect(ac.fuelRangeKm).toBeUndefined(); // ön koşul: idle rosterda bu alan yok

    render(<UnitDetailsPanel displayData={[ac]} {...baseProps} />);

    expect(screen.getByText("Range")).toBeTruthy();
    expect(screen.getByText("Battery Life Left")).toBeTruthy();
    // Eksik değerler "—" olarak gösterilir, sayı uydurulmaz.
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
  });

  it("backend anketi dolduysa gerçek değerler gösterilir", () => {
    const ac = {
      ...generateInitialAircraftData(1)[0],
      selected: true, fuelRangeKm: 42.4, batteryMinutesRemaining: 17.6,
    };
    render(<UnitDetailsPanel displayData={[ac]} {...baseProps} />);
    expect(screen.getByText("42")).toBeTruthy(); // 42.4.toFixed(0)
    expect(screen.getByText("18")).toBeTruthy(); // Math.round(17.6)
  });
});
