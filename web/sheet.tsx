import { Drawer } from "@earendil-works/elanor-react";
import type { ReactNode } from "react";

export function Sheet({
  title,
  about,
  isFurther = false,
  className = "",
  children,
}: {
  title: ReactNode;
  about?: ReactNode;
  isFurther?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Drawer.Portal>
      <Drawer.Backdrop className="scrim" forceRender={isFurther} />
      <Drawer.Viewport className="clear-of-edges">
        <Drawer.Popup
          className={`sheet chat-sheet ${className}`}
          render={(props, state) => <div {...props} inert={!state.open} />}
        >
          <Drawer.Content>
            <div className="grab" aria-hidden="true" />
            <Drawer.Title className="name">{title}</Drawer.Title>
            {about}
            {children}
          </Drawer.Content>
        </Drawer.Popup>
      </Drawer.Viewport>
    </Drawer.Portal>
  );
}
