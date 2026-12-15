import {
  IMAGE_TYPES,
  type ImageKind,
  imagePath,
} from "@nextreception/contract";
import { UploadIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useEffect, useId, useRef, useState } from "react";
import { type SendResult, uploadImage } from "./api.js";
import styles from "./KioskSetup.module.css";
import { ProblemWith } from "./states.js";

// An image for the kiosk, uploaded as soon as it's chosen and kept with
// the button when it's saved (Luke, 15 Dec): its thumbnail, Upload or
// Replace, and Remove. One uploaded and never saved is deleted by the API
// a day later.
export function ImagePicker({
  kind,
  imageId,
  label,
  what,
  caption,
  problem,
  onChange,
}: {
  kind: ImageKind;
  imageId: number | null;
  // Shown above it, e.g. "Logo".
  label: string;
  // What the image is of, for its alternative text and its buttons, e.g.
  // "logo for Freight Co".
  what: string;
  caption: string;
  // The API's problem with the saved id, if any.
  problem: string | null;
  onChange: (imageId: number | null) => void;
}) {
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [failed, setFailed] = useState<SendResult<unknown> | null>(null);
  // The latest onChange, so an upload that ends after the list moved
  // changes the right thing; and whether it's still shown, so one that
  // ends after it's removed changes nothing.
  const changed = useRef(onChange);
  const shown = useRef(true);
  useEffect(() => {
    changed.current = onChange;
  });
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  async function upload(chosen: File) {
    setUploading(true);
    setFailed(null);
    const result = await uploadImage(kind, chosen);
    if (!shown.current) return;
    setUploading(false);
    if (result.state === "ok") {
      changed.current(result.data.id);
    } else {
      setFailed(result);
    }
  }

  const refusal = failed?.state === "refused" ? failed.message : null;
  return (
    <div className={styles.image} role="group" aria-labelledby={id}>
      <span id={id} className={styles.imageLabel}>
        {label}
      </span>
      <div className={styles.imageRow}>
        {imageId === null ? (
          <span
            className={
              kind === "COURIER_LOGO" ? styles.imageNoLogo : styles.imageNoPhoto
            }
          >
            None
          </span>
        ) : (
          <img
            className={
              kind === "COURIER_LOGO" ? styles.imageLogo : styles.imagePhoto
            }
            src={imagePath(imageId)}
            alt={what}
          />
        )}
        <div className={styles.rowButtons}>
          <Button
            size="small"
            leadingVisual={UploadIcon}
            loading={uploading}
            aria-label={`${imageId === null ? "Upload" : "Replace"} ${what}`}
            onClick={() => {
              file.current?.click();
            }}
          >
            {imageId === null ? "Upload" : "Replace"}
          </Button>
          {imageId !== null && (
            <Button
              size="small"
              aria-label={`Remove ${what}`}
              disabled={uploading}
              onClick={() => {
                setFailed(null);
                onChange(null);
              }}
            >
              Remove
            </Button>
          )}
        </div>
      </div>
      <input
        ref={file}
        type="file"
        accept={IMAGE_TYPES.join(",")}
        aria-label={`Choose ${what}`}
        hidden
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          // Choosing the same file again is a change too.
          event.target.value = "";
          if (chosen !== undefined) void upload(chosen);
        }}
      />
      <span className={styles.muted}>{caption}</span>
      {failed !== null && failed.state !== "refused" && (
        <ProblemWith result={failed} />
      )}
      {(refusal ?? problem) !== null && (
        <p className={styles.failed} role="alert">
          {refusal ?? problem}
        </p>
      )}
    </div>
  );
}
