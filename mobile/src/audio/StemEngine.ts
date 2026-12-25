import { AudioContext } from "react-native-audio-api";

import { AudioContextLike, StemEngine } from "./StemEngineCore";

export * from "./StemEngineCore";

export const stemEngine = new StemEngine(
  () => new AudioContext() as unknown as AudioContextLike
);
