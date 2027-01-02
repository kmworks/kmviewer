import { View } from "nsh";
import { currentWindow, titleBar } from "nsh/desktop";

/** Whether the current window can be moved by dragging its hidden title bar
 * (a full screen window does not move). Call while rendering. */
export function useWindowDraggable(): () => boolean {
  const win = currentWindow();
  return () => win.state()?.mode !== "fullScreen";
}

/** Top space reserved below the hidden title bar in windowed mode so pages
 * stay clear of system window controls and the quiet title; `0` in full
 * screen where the OS hides them. Call while rendering. */
export function useReaderTopInset(): () => number {
  const win = currentWindow();
  return () => (win.state()?.mode === "fullScreen" ? 0 : Math.max(56, titleBar().height));
}

/** Top-edge drag region for a window with `titleBar: { style: "hidden" }`.
 * Hiding the system title bar leaves Windows and Linux with no caption to
 * grab, so the app must mark its own drag region; macOS only falls back to
 * the top strip where no view takes presses. Render it below interactive
 * chrome (earlier in JSX) so controls keep their presses. */
export function WindowDragStrip(props: { testID?: string }) {
  const draggable = useWindowDraggable();
  return (
    <View
      testID={props.testID ?? "window-drag-strip"}
      desktop={{ windowDrag: draggable() }}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        // Floor keeps the strip grabbable before the platform reports its area.
        height: Math.max(28, titleBar().height),
        pointerEvents: draggable() ? "auto" : "none",
      }}
    />
  );
}
