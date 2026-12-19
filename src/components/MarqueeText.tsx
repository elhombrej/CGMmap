// A single line of text that fits its box. When the text is longer than the box (the toasts have a fixed width
// range), it waits two seconds and then slides slowly to the left until its end shows, so it can be read without
// growing the box. The slide distance and duration are measured, and set as CSS variables used by the
// "marquee-slide" animation in src/styles/theme.css. With "reduce motion" the CSS shows an ellipsis instead.

import { useLayoutEffect, useRef, useState, type ReactElement } from "react";

// How fast the text moves, in pixels per second: slow enough to read while it moves.
const SLIDE_PIXELS_PER_SECOND: number = 32;

export function MarqueeText({ text, className }: { text: string; className?: string }): ReactElement {
  const boxReference = useRef<HTMLDivElement | null>(null);
  const textReference = useRef<HTMLSpanElement | null>(null);
  // How many pixels the text is wider than its box; 0 when it fits.
  const [overflowPixels, setOverflowPixels] = useState<number>(0);

  useLayoutEffect(() => {
    const measure = (): void => {
      const box: HTMLDivElement | null = boxReference.current;
      const inner: HTMLSpanElement | null = textReference.current;
      if (box && inner) setOverflowPixels(Math.max(0, Math.ceil(inner.scrollWidth - box.clientWidth)));
    };
    measure();
    const observer: ResizeObserver = new ResizeObserver(measure);
    if (boxReference.current) observer.observe(boxReference.current);
    return () => observer.disconnect();
  }, [text]);

  const isOverflowing: boolean = overflowPixels > 0;
  return (
    <div ref={boxReference} className={`marquee-box ${className ?? ""}`} title={isOverflowing ? text : undefined}>
      <span
        ref={textReference}
        className={`marquee-text ${isOverflowing ? "is-sliding" : ""}`}
        style={isOverflowing ? ({ ["--marquee-distance" as string]: `${overflowPixels}px`, ["--marquee-duration" as string]: `${overflowPixels / SLIDE_PIXELS_PER_SECOND}s` } as React.CSSProperties) : undefined}
      >
        {text}
      </span>
    </div>
  );
}
