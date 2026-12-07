import { describe, expect, it } from "vitest";
import { relativeTime, timeGroup } from "./time-groups";

const now = new Date(2026, 11, 7, 20, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

describe("timeGroup", () => {
  it("groups recent items by elapsed time, then by part of day", () => {
    expect(timeGroup(at(7, 19, 55), now)).toBe("Il y a quelques minutes");
    expect(timeGroup(at(7, 19, 20), now)).toBe("Dernière heure");
    expect(timeGroup(at(7, 18, 30), now)).toBe("Ce soir");
    expect(timeGroup(at(7, 14), now)).toBe("Cet après-midi");
    expect(timeGroup(at(7, 8), now)).toBe("Ce matin");
  });

  it("uses Hier, then the full date", () => {
    expect(timeGroup(at(6, 23), now)).toBe("Hier");
    expect(timeGroup(at(3, 10), now)).toBe("Jeudi 3 décembre");
  });
});

describe("relativeTime", () => {
  it("describes the distance in French", () => {
    expect(relativeTime(new Date(2026, 11, 7, 19, 59, 30), now)).toBe("à l'instant");
    expect(relativeTime(at(7, 19, 30), now)).toBe("il y a 30 minutes");
    expect(relativeTime(at(6, 20), now)).toBe("hier");
  });
});
