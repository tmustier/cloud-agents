`waymote.js` and `waymote.d.ts` of [`@rockorager/waymote`](https://github.com/rockorager/waymote) 0.1.11, under its
[MIT licence](LICENSE). Local changes: `input.commitText` exposes the same input-method path used for typing without a clipboard write. The default of `audioWorkletURL` is gone, as Pi Roam's plugin builds refuse
`import.meta.url`. Sound therefore needs that option. Keep the version the same as the server's in
`container/Dockerfile`.
