import { type RefObject, useEffect } from "react";

// A mouse used as a finger, as a browser's device mode does it (Luke,
// 15 Dec): inside `root`, dragging scrolls whatever is under the pointer
// that scrolls, and it carries on a little when let go; a drag isn't a
// tap, so it clicks nothing. A press that doesn't move is a tap as usual.
// The wheel scrolls as it always does.

// How far the pointer moves before a press is a drag, in pixels.
const DRAG_START = 5;
// How quickly a fling slows: its speed is kept by this much a frame.
const FRICTION = 0.95;
// Slower than this, in pixels a millisecond, a fling stops.
const STOPPED = 0.02;

export function useTouchScroll(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = root.current;
    if (element === null) return;

    let press: {
      pointerId: number;
      scroller: HTMLElement | null;
      startY: number;
      lastY: number;
      lastTime: number;
      speed: number;
      dragging: boolean;
    } | null = null;
    let fling = 0;
    // A drag just ended: the click it makes isn't a tap.
    let swallowClick = false;

    const stopFling = () => {
      cancelAnimationFrame(fling);
      fling = 0;
    };

    // The nearest element under the pointer that can scroll up or down,
    // inside root.
    const scrollerOf = (target: EventTarget | null): HTMLElement | null => {
      let node = target instanceof HTMLElement ? target : null;
      while (node !== null && element.contains(node)) {
        const { overflowY } = getComputedStyle(node);
        if (
          (overflowY === "auto" || overflowY === "scroll") &&
          node.scrollHeight > node.clientHeight
        ) {
          return node;
        }
        node = node.parentElement;
      }
      return null;
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      stopFling();
      press = {
        pointerId: event.pointerId,
        scroller: scrollerOf(event.target),
        startY: event.clientY,
        lastY: event.clientY,
        lastTime: event.timeStamp,
        speed: 0,
        dragging: false,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (press?.pointerId !== event.pointerId) return;
      if (!press.dragging) {
        if (Math.abs(event.clientY - press.startY) < DRAG_START) return;
        press.dragging = true;
        element.setPointerCapture(event.pointerId);
        element.dataset.dragging = "true";
      }
      const moved = event.clientY - press.lastY;
      const elapsed = Math.max(1, event.timeStamp - press.lastTime);
      if (press.scroller !== null) press.scroller.scrollTop -= moved;
      // The speed of the last few moves, for the fling.
      press.speed = 0.8 * (moved / elapsed) + 0.2 * press.speed;
      press.lastY = event.clientY;
      press.lastTime = event.timeStamp;
    };

    const onPointerUp = (event: PointerEvent) => {
      if (press?.pointerId !== event.pointerId) return;
      const { dragging, scroller } = press;
      let { speed } = press;
      press = null;
      if (!dragging) return;
      swallowClick = true;
      delete element.dataset.dragging;
      if (element.hasPointerCapture(event.pointerId)) {
        element.releasePointerCapture(event.pointerId);
      }
      if (scroller === null) return;
      let last = performance.now();
      const step = (time: number) => {
        const elapsed = time - last;
        last = time;
        scroller.scrollTop -= speed * elapsed;
        speed *= FRICTION ** (elapsed / 16);
        fling = Math.abs(speed) < STOPPED ? 0 : requestAnimationFrame(step);
      };
      fling = requestAnimationFrame(step);
    };

    const onClick = (event: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    // A press that isn't followed by a click (let go outside, say) doesn't
    // leave the next tap swallowed.
    const onPointerDownReset = () => {
      swallowClick = false;
    };

    element.addEventListener("pointerdown", onPointerDownReset, true);
    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("pointermove", onPointerMove);
    element.addEventListener("pointerup", onPointerUp);
    element.addEventListener("pointercancel", onPointerUp);
    element.addEventListener("click", onClick, true);
    return () => {
      stopFling();
      element.removeEventListener("pointerdown", onPointerDownReset, true);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("pointercancel", onPointerUp);
      element.removeEventListener("click", onClick, true);
    };
  }, [root]);
}
