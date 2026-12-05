import { useRef, useState } from "react";

const ACCEPTED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);

export function FileDrop({ file, onFileChange }: { file: File | null; onFileChange: (file: File | null) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const touch = navigator.maxTouchPoints > 0;

  function choose(fileList: FileList | null) {
    setError("");
    const next = fileList?.item(0) ?? null;
    if (!next) return;
    if (!ACCEPTED_TYPES.has(next.type) || next.size > 20 * 1024 * 1024 || next.size === 0) {
      setError(next.size > 20 * 1024 * 1024 ? "Tệp vượt quá 20 MB." : "Chọn tệp PDF, JPG hoặc PNG có nội dung.");
      onFileChange(null);
      return;
    }
    onFileChange(next);
  }

  return (
    <section
      className={`file-drop${dragging ? " is-dragging" : ""}`}
      onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => { event.preventDefault(); setDragging(false); choose(event.dataTransfer.files); }}
      aria-label="Vùng chọn tệp"
    >
      <input
        ref={inputRef}
        className="visually-hidden"
        type="file"
        tabIndex={-1}
        aria-label="Chọn tệp PDF, JPG hoặc PNG"
        accept="application/pdf,image/jpeg,image/png"
        onChange={(event) => choose(event.currentTarget.files)}
      />
      <button className="file-picker" type="button" onClick={() => inputRef.current?.click()} aria-describedby="file-hint">
        <span className="upload-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 16V4m0 0L7 9m5-5 5 5M4 20h16" /></svg></span>
        <strong>{file ? file.name : touch ? "Chọn file" : "Chọn file hoặc kéo thả tệp vào đây"}</strong>
        <span id="file-hint">{file ? `${(file.size / (1024 * 1024)).toFixed(1).replace(".", ",")} MB` : "PDF, JPG, PNG · tối đa 20 MB"}</span>
        {file && <span className="change-file">Chọn tệp khác</span>}
      </button>
      {error && <p role="alert" className="notice notice-error">{error}</p>}
    </section>
  );
}
