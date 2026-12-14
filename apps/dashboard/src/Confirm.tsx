import { Dialog } from "@primer/react";
import { type ReactNode, useState } from "react";

// A change to confirm first: what happens, in words, then Cancel or the
// action, which stays pressed while the change is made.
export function Confirm({
  title,
  action,
  danger = false,
  onClose,
  onConfirm,
  children,
}: {
  title: string;
  action: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footerButtons={[
        { content: "Cancel", onClick: onClose, disabled: busy },
        {
          buttonType: danger ? "danger" : "primary",
          content: action,
          disabled: busy,
          onClick: () => {
            setBusy(true);
            void onConfirm();
          },
        },
      ]}
    >
      {children}
    </Dialog>
  );
}
