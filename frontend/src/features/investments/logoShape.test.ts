import { classify, opaqueBox } from "./logoShape";

const SIZE = 64;
type Rgba = [number, number, number, number];
const CLEAR: Rgba = [0, 0, 0, 0];

/** A 64×64 RGBA image, each pixel painted by `paint` (clear where it returns null). */
function image(paint: (x: number, y: number) => Rgba | null) {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++)
      data.set(paint(x, y) ?? CLEAR, (y * SIZE + x) * 4);
  return data;
}

const BLUE: Rgba = [20, 60, 160, 255];
const WHITE: Rgba = [255, 255, 255, 255];
const ORANGE: Rgba = [247, 147, 26, 255];
const BLACK: Rgba = [0, 0, 0, 255];

test("a square that fills its file is full, and not light", () => {
  expect(
    classify(
      image(() => BLUE),
      SIZE,
      SIZE,
    ),
  ).toEqual({
    kind: "full",
    light: false,
    box: { x: 0, y: 0, w: 64, h: 64 },
  });
});

test("a coin's disc with a transparent margin is full, its box the disc's", () => {
  const disc = image((x, y) =>
    (x + 0.5 - 32) ** 2 + (y + 0.5 - 32) ** 2 <= 30 ** 2 ? ORANGE : null,
  );
  const shape = classify(disc, SIZE, SIZE)!;
  expect(shape.kind).toBe("full");
  expect(shape.light).toBe(false);
  expect(shape.box).toEqual({ x: 2, y: 2, w: 60, h: 60 });
});

test("a wide wordmark is a mark, its box only the words", () => {
  const word = image((x, y) =>
    y >= 25 && y < 40 && x >= 4 && x < 60 && (x - 4) % 6 < 4 ? BLACK : null,
  );
  const shape = classify(word, SIZE, SIZE)!;
  expect(shape.kind).toBe("mark");
  expect(shape.light).toBe(false);
  expect(shape.box).toEqual({ x: 4, y: 25, w: 56, h: 15 });
});

test("a white mark on a transparent ground is a light mark", () => {
  // A cross: square box, but most of the circle inside it is transparent.
  const cross = image((x, y) =>
    (x >= 28 && x < 36) || (y >= 28 && y < 36) ? WHITE : null,
  );
  expect(classify(cross, SIZE, SIZE)).toMatchObject({
    kind: "mark",
    light: true,
  });
});

test("a white square with a small dark mark is full and light", () => {
  const square = image((x, y) =>
    x >= 26 && x < 38 && y >= 22 && y < 40 ? BLACK : WHITE,
  );
  expect(classify(square, SIZE, SIZE)).toMatchObject({
    kind: "full",
    light: true,
  });
});

test("a ring with a hole is a mark: the circle inside it is not filled", () => {
  const ring = image((x, y) => {
    const d = (x + 0.5 - 32) ** 2 + (y + 0.5 - 32) ** 2;
    return d <= 31 ** 2 && d >= 20 ** 2 ? ORANGE : null;
  });
  expect(classify(ring, SIZE, SIZE)!.kind).toBe("mark");
});

test("faint pixels (alpha 16 or less) are not part of the logo; an empty file has no box", () => {
  const faint = image(() => [0, 0, 0, 16]);
  expect(opaqueBox(faint, SIZE, SIZE)).toBe(null);
  expect(classify(faint, SIZE, SIZE)).toBe(null);
});

describe("analyse and its cache, on a stubbed image and canvas", () => {
  // The setup file mocks the loaders for every other test (jsdom decodes nothing): these
  // read the real ones.
  type Real = typeof import("./logoShape");
  const real = () => vi.importActual<Real>("./logoShape");

  let pixels: Uint8ClampedArray;
  let decodes: number;
  let decodeFails: boolean;

  beforeEach(() => {
    decodes = 0;
    decodeFails = false;
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        naturalWidth = SIZE;
        naturalHeight = SIZE;
        decode() {
          decodes++;
          return decodeFails
            ? Promise.reject(new Error("cannot decode"))
            : Promise.resolve();
        }
      },
    );
    const create = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(
      (tag: string, options?: ElementCreationOptions) => {
        if (tag !== "canvas") return create(tag, options);
        const context = {
          drawImage: vi.fn(),
          getImageData: () => ({ data: pixels }),
          imageSmoothingEnabled: false,
          imageSmoothingQuality: "low",
        };
        return {
          width: 0,
          height: 0,
          getContext: () => context,
          toDataURL: () => "data:image/png;base64,REDRAWN",
        } as unknown as HTMLCanvasElement;
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("a full square is full, redrawn", async () => {
    pixels = image(() => BLUE);
    expect(await (await real()).analyse("/logo/full")).toEqual({
      kind: "full",
      light: false,
      src: "data:image/png;base64,REDRAWN",
    });
  });

  test("a mark on a transparent ground is a mark, redrawn", async () => {
    pixels = image((x, y) =>
      (x >= 28 && x < 36) || (y >= 28 && y < 36) ? BLACK : null,
    );
    expect(await (await real()).analyse("/logo/mark")).toMatchObject({
      kind: "mark",
      src: "data:image/png;base64,REDRAWN",
    });
  });

  test("a logo worked out is kept; one that couldn't be decoded is asked again", async () => {
    const { loadLogoShape, cachedLogoShape, analyse } = await real();
    decodeFails = true;
    expect(await analyse("/logo/broken")).toBeNull();
    // Shown as the stored file meanwhile, and not kept: the next badge tries again.
    expect(await loadLogoShape("/logo/broken")).toEqual({
      kind: "mark",
      light: false,
      src: "/logo/broken",
    });
    expect(cachedLogoShape("/logo/broken")).toBeUndefined();
    decodeFails = false;
    pixels = image(() => BLUE);
    expect((await loadLogoShape("/logo/broken")).kind).toBe("full");
    expect(cachedLogoShape("/logo/broken")?.kind).toBe("full");
    const before = decodes;
    await loadLogoShape("/logo/broken");
    expect(decodes).toBe(before);
  });
});
