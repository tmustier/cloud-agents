import { Component, createElement, memo } from "react";
import type { ComponentType } from "react";
import { flushSync } from "react-dom";
import type { Place } from "./places.ts";

const refresh = new Map<Place, () => void>();

export function reveal(place: Place): void {
  refresh.get(place)?.();
}

export function deferCovered<Props extends object>(
  place: Place,
  Screen: ComponentType<Props>,
  skip: (before: Props, next: Props) => boolean,
) {
  const MemoScreen = memo(Screen);
  return class Deferred extends Component<Props> {
    private drawn = this.props;

    override componentDidMount(): void {
      refresh.set(place, () => {
        if (this.drawn !== this.props) {
          flushSync(() => this.forceUpdate());
        }
      });
    }

    override componentWillUnmount(): void {
      refresh.delete(place);
    }

    override shouldComponentUpdate(next: Props): boolean {
      return !skip(this.drawn, next);
    }

    override componentDidUpdate(): void {
      this.drawn = this.props;
    }

    override render() {
      return createElement(MemoScreen, this.props);
    }
  };
}
