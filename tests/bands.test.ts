import { describe, expect, it } from "vitest";
import { vegetationIndex } from "@/lib/v3";
import { describeBands, roleOfName, rolesFromNames } from "@/lib/bands";
import { stretchToBytes } from "@/lib/stretch";
import { rgbaTile, writeGeotiff } from "@/tests/tiff-fixture";

describe("band names", () => {
  it("recognises common sensor names", () => {
    expect(roleOfName("Red")).toBe("red");
    expect(roleOfName("RedEdge")).toBe("rededge");
    expect(roleOfName("Red Edge")).toBe("rededge");
    expect(roleOfName("red_668")).toBe("red");
    expect(roleOfName("NIR")).toBe("nir");
    expect(roleOfName("Near Infrared")).toBe("nir");
    expect(roleOfName("Blue (475 nm)")).toBe("blue");
    expect(roleOfName("green_560")).toBe("green");
    expect(roleOfName("Alpha")).toBe("alpha");
    expect(roleOfName("")).toBe(null);
    expect(roleOfName("Band 4")).toBe(null);
  });

  it("finds red, green and blue in any order, or none", () => {
    expect(rolesFromNames(["Blue", "Green", "Red", "RedEdge", "NIR"])).toEqual({ red: 2, green: 1, blue: 0 });
    expect(rolesFromNames(["NIR", "RedEdge", "Red", "Green", "Blue", "Alpha"])).toEqual({ red: 2, green: 3, blue: 4 });
    expect(rolesFromNames(["", "", "", "", ""])).toBeNull();
    expect(rolesFromNames(["Green", "Red", "RedEdge", "NIR"])).toBeNull();
    expect(rolesFromNames(["Red", "Red", "Green", "Blue"])).toBeNull();
  });
});

describe("orthomosaic kind", () => {
  it("reads an ordinary 8-bit RGBA mosaic as RGB, with no choices", async () => {
    const tiff = writeGeotiff([
      { width: 16, height: 16, res: 0.05, originX: 500000, originY: 3300000, epsg: 32614, samples: 4, photometric: 2, extraSamples: [2], tiles: rgbaTile(() => [10, 40, 70, 255]) },
    ]);
    const info = await describeBands(new Blob([tiff]));
    expect(info.kind).toBe("rgb");
    expect(info.count).toBe(4);
  });
});

describe("stretch", () => {
  it("maps 16-bit and reflectance data to the same bytes, and empty pixels to 0", () => {
    const n = 1000;
    const make = (scale: number) => [0, 1, 2].map((band) => Float32Array.from({ length: n }, (_, i) => (i === 0 ? 0 : (500 + i * (band + 2)) * scale)));
    const a = stretchToBytes(make(1));
    const b = stretchToBytes(make(1 / 32768));
    expect(a[0][0]).toBe(0);
    expect(a[1][1]).toBeGreaterThanOrEqual(1);
    expect(Math.max(...a[2])).toBeLessThanOrEqual(250);
    for (let band = 0; band < 3; band++) expect(Array.from(a[band])).toEqual(Array.from(b[band]));
  });
});

it("uses the chosen NIR, red and red-edge planes for vegetation indices", () => {
  const nir = new Float32Array([8, 4]);
  const red = new Float32Array([2, 4]);
  const rededge = new Float32Array([4, 2]);
  expect(Array.from(vegetationIndex(nir, red))).toEqual([0.6, 0]);
  expect(Array.from(vegetationIndex(nir, rededge))).toEqual([1 / 3, 1 / 3]);
});
