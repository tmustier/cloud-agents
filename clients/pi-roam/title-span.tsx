import { useTitleRow, widestFree } from "@earendil-works/pi-roam/v1/web/chrome";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";

/** How far `element`, at the window's top, must keep its content from its sides to be clear of what Pi draws there. */
export function useTitleInset(element: RefObject<HTMLElement | null>) {
	const row = useTitleRow();
	const [inset, setInset] = useState({ left: 0, right: 0 });
	useLayoutEffect(() => {
		const header = element.current;
		if (row === null || header === null) {
			setInset({ left: 0, right: 0 });
			return;
		}
		const measure = () => {
			const box = header.getBoundingClientRect();
			const free = widestFree(row.free(), box.left, box.right);
			const next =
				free === undefined ? { left: 0, right: 0 } : { left: free.left - box.left, right: box.right - free.right };
			setInset((now) => (now.left === next.left && now.right === next.right ? now : next));
		};
		measure();
		const stop = row.watch(measure);
		const resized = new ResizeObserver(measure);
		resized.observe(header);
		return () => {
			stop();
			resized.disconnect();
		};
	}, [row, element]);
	return inset;
}

/** A row at the window's top, its content kept clear of what Pi draws there. */
export function TitleSpan({ className, children }: { readonly className?: string; readonly children: ReactNode }) {
	const element = useRef<HTMLElement>(null);
	const inset = useTitleInset(element);
	return (
		<header
			ref={element}
			className={className}
			style={{
				borderInline: 0,
				paddingLeft: `calc(${inset.left}px + var(--span-inset))`,
				paddingRight: `calc(${inset.right}px + var(--span-inset))`,
			}}
		>
			{children}
		</header>
	);
}
