import { useEffect, useState } from "react";
import { useModal, closeModal } from "../app/modal";
import { useStore, setState } from "../app/store";

export function ModalHost() {
  const modal = useModal((s) => s.modal);
  const [value, setValue] = useState("");
  useEffect(() => setValue(modal?.value ?? ""), [modal]);
  if (!modal) return null;
  return (
    <div className="overlay modal-overlay" onMouseDown={() => closeModal(null)}>
      <form className="modal" onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); closeModal(modal.kind === "input" ? value : modal.buttons?.find((b) => b.primary)?.value ?? "ok"); }}>
        <div className="dialog-title">{modal.title}</div>
        {modal.message && <p style={{ whiteSpace: "pre-wrap", maxHeight: "40vh", overflow: "auto" }}>{modal.message}</p>}
        {modal.kind === "input" && <input autoFocus value={value} placeholder={modal.placeholder} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.target.select()} onKeyDown={(e) => e.key === "Escape" && closeModal(null)} />}
        <div className="dialog-buttons">
          {modal.kind === "input" ? (
            <>
              <button type="button" onClick={() => closeModal(null)}>Cancel</button>
              <button type="submit" className="primary">OK</button>
            </>
          ) : (
            modal.buttons!.map((b) => (
              <button key={b.value} type={b.primary ? "submit" : "button"} autoFocus={b.primary} className={b.primary ? "primary" : b.danger ? "danger" : ""} onClick={b.primary ? undefined : () => closeModal(b.value)} onKeyDown={(e) => e.key === "Escape" && closeModal(null)}>{b.label}</button>
            ))
          )}
        </div>
      </form>
    </div>
  );
}

export function AboutDialog() {
  const perl = useStore((s) => s.perl);
  return (
    <div className="overlay" onMouseDown={() => setState({ dialog: null })}>
      <div className="modal about" onMouseDown={(e) => e.stopPropagation()}>
        <img src="/logo.svg" width={72} height={72} alt="" />
        <h2>CamelCode 1.0.0</h2>
        <p>A lightweight IDE for Perl, Template Toolkit and CGI development.</p>
        <p className="muted small">{perl ? `Using perl ${perl.version} at ${perl.path}` : "No Perl interpreter configured"}</p>
        <div className="dialog-buttons"><button className="primary" onClick={() => setState({ dialog: null })}>Close</button></div>
      </div>
    </div>
  );
}
