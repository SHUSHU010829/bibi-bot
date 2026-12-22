// gif-encoder-2 沒有附型別，但 GIF 那幾支只用到建構子與這幾個方法。
declare module "gif-encoder-2" {
  import type { CanvasRenderingContext2D } from "canvas";

  class GIFEncoder {
    constructor(
      width: number,
      height: number,
      algorithm?: "neuquant" | "octree",
      useOptimizer?: boolean,
      totalFrames?: number,
    );
    start(): void;
    addFrame(input: CanvasRenderingContext2D): void;
    finish(): void;
    setFrameRate(fps: number): void;
    setDelay(ms: number): void;
    setDispose(code: number): void;
    setRepeat(repeat: number): void;
    setTransparent(color: number): void;
    setQuality(quality: number): void;
    setThreshold(threshold: number): void;
    setPaletteSize(size: number): void;
    out: { getData(): Buffer };
  }

  export = GIFEncoder;
}
