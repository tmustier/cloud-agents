import { lazy, useState } from "react";
import type { ComponentType } from "react";

// React.lazy renders its fallback first even when the module has already loaded, so a loaded screen is drawn directly.
export function screen<Props extends object>(read: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | undefined;
  const load = async () => {
    loaded = await read();
    return { default: loaded };
  };
  const Lazy: ComponentType<Props> = lazy(load);
  function Screen(props: Props) {
    const [View] = useState(() => loaded ?? Lazy);
    return <View {...props} />;
  }
  return [Screen, load] as const;
}

export const [Chat, loadChat] = screen(async () => (await import("./chat.tsx")).Chat);
