import { ActionList, ActionMenu, VisuallyHidden } from "@primer/react";
import { useId, useRef, useState, type FocusEvent } from "react";
import styles from "./pickers.module.css";

// A choice of one from a few (brief 5, C4; Luke, 14 Dec): Primer's
// ActionMenu, as dashboard.md says for filters, in place of the browser's
// own select. Its label names it, and its button shows what's chosen, so a
// screen reader hears both ("Type, All types").

export interface MenuOption<T extends string> {
  value: T;
  label: string;
}

export function MenuSelect<T extends string>({
  label,
  labelHidden = false,
  options,
  value,
  onChange,
  disabled = false,
  empty,
}: {
  label: string;
  // For a choice whose place says what it is (the header's site).
  labelHidden?: boolean;
  options: readonly MenuOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  // What the button says when nothing is chosen.
  empty?: string;
}) {
  const labelId = useId();
  const buttonId = useId();
  const [open, setOpen] = useState(false);
  // Primer's menu opens on its first item. In a long list (the times to
  // leave) that hides what's chosen, so until a key is pressed in the open
  // menu, focus that lands anywhere else moves to the chosen item, which
  // scrolls it into view. Primer focuses the first item more than once as
  // it opens (a second time, after a timeout, when opened from the
  // keyboard), hence every time rather than once; and a frame later, as its
  // focus zone would otherwise move focus straight back.
  const moved = useRef(false);
  const chosen = options.find((option) => option.value === value);
  const name = <span id={labelId}>{label}</span>;

  function toChosen(event: FocusEvent<HTMLUListElement>) {
    if (moved.current) return;
    const item = event.currentTarget.querySelector<HTMLElement>(
      '[aria-checked="true"]',
    );
    if (item === null || item === event.target) return;
    requestAnimationFrame(() => {
      if (moved.current || !item.isConnected) return;
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: "center" });
    });
  }

  return (
    <div className={styles.field}>
      {labelHidden ? (
        <VisuallyHidden>{name}</VisuallyHidden>
      ) : (
        <div className={styles.label}>{name}</div>
      )}
      <ActionMenu
        open={open}
        onOpenChange={(next) => {
          moved.current = false;
          setOpen(next);
        }}
      >
        <ActionMenu.Button
          id={buttonId}
          aria-labelledby={`${labelId} ${buttonId}`}
          disabled={disabled}
        >
          {chosen?.label ?? empty ?? ""}
        </ActionMenu.Button>
        <ActionMenu.Overlay maxHeight="medium">
          <ActionList
            selectionVariant="single"
            aria-label={label}
            onFocus={toChosen}
            onKeyDown={() => {
              moved.current = true;
            }}
          >
            {options.map((option) => (
              <ActionList.Item
                key={option.value}
                selected={option.value === value}
                onSelect={() => {
                  onChange(option.value);
                }}
              >
                {option.label}
              </ActionList.Item>
            ))}
          </ActionList>
        </ActionMenu.Overlay>
      </ActionMenu>
    </div>
  );
}
