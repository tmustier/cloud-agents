declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class Microphone extends AudioWorkletProcessor {
  process(inputs: Array<Array<Float32Array>>) {
    const mono = inputs[0]?.[0];
    if (mono?.length) {
      this.port.postMessage(mono);
    }
    return true;
  }
}

registerProcessor("microphone", Microphone);
