import { describe, expect, it } from "vitest";
import { characterIconFallbacks, characterIconUrl } from "./names";

describe("characterIconFallbacks", () => {
  it("prioritizes GameTora alt thumbnails before uma.guide and base fallbacks", () => {
    const urls = characterIconFallbacks(100702);
    expect(urls).toEqual([
      "https://gametora.com/images/umamusume/characters/thumb/chara_stand_1007_100702.png",
      "https://uma.guide/icon/uma/chr_icon_1007_100702_01.webp",
      "https://gametora.com/images/umamusume/characters/thumb/chara_stand_1007_100701.png",
      "https://uma.guide/icon/uma/chr_icon_1007_100701_01.webp",
    ]);
    expect(characterIconUrl(100702)).toBe(urls[0]);
  });

  it("omits duplicate base-card fallbacks for base cards", () => {
    expect(characterIconFallbacks(100701)).toEqual([
      "https://gametora.com/images/umamusume/characters/thumb/chara_stand_1007_100701.png",
      "https://uma.guide/icon/uma/chr_icon_1007_100701_01.webp",
    ]);
  });
});
