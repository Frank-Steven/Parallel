import { describe, expect, it } from "vitest";
import { RARE_TIPS, TRANSITION_TIPS } from "./tips-data";
import { TipDeck } from "./transition-tips";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("transition tips data", () => {
  it("provides a large, unique, non-tutorial pool across four categories", () => {
    expect(TRANSITION_TIPS.length).toBeGreaterThanOrEqual(100);
    const all = [...TRANSITION_TIPS, ...RARE_TIPS];
    const texts = all.map((t) => t.text);
    expect(new Set(texts).size).toBe(texts.length);

    const kinds = new Set(TRANSITION_TIPS.map((t) => t.kind));
    expect(kinds).toEqual(new Set(["story", "world", "mech", "dev"]));

    for (const item of all) {
      expect(item.text.length).toBeGreaterThanOrEqual(8);
      expect(item.text.length).toBeLessThanOrEqual(56);
      expect(item.text).not.toMatch(/WASD/i);
      expect(item.text).not.toMatch(/^Tips[:：]/i);
      expect(item.text).not.toMatch(/按\s*[WASD]/i);
    }
  });
});

describe("TipDeck", () => {
  it("shuffles without repeating inside a bag and avoids cross-bag repeats", () => {
    const deck = new TipDeck({ rareChance: 0, random: mulberry32(42) });
    const seenAcrossBags: string[] = [];
    const rounds = Math.ceil(TRANSITION_TIPS.length / 5);
    for (let r = 0; r < rounds; r++) {
      const batch: string[] = [];
      for (let i = 0; i < TRANSITION_TIPS.length; i++) {
        const item = deck.next();
        batch.push(item.text);
        if (seenAcrossBags.length > 0) {
          expect(item.text).not.toBe(seenAcrossBags[seenAcrossBags.length - 1]);
        }
        seenAcrossBags.push(item.text);
      }
      expect(new Set(batch).size).toBe(TRANSITION_TIPS.length);
    }
  });

  it("draws rare tips probabilistically and never back-to-back", () => {
    let calls = 0;
    const alwaysZero = () => {
      calls++;
      return 0;
    };
    const deck = new TipDeck({ rareChance: 0.06, random: alwaysZero });
    const first = deck.next();
    expect(RARE_TIPS.map((t) => t.text)).toContain(first.text);
    const second = deck.next();
    expect(RARE_TIPS.map((t) => t.text)).not.toContain(second.text);
    expect(calls).toBeGreaterThan(0);
  });
});
