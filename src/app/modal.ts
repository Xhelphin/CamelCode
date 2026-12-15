// Promise-based input/confirm dialogs (native prompt()/confirm() are unreliable in webviews).
import { create } from "zustand";

export interface ModalSpec {
  kind: "input" | "confirm";
  title: string;
  message?: string;
  value?: string;
  placeholder?: string;
  buttons?: { label: string; value: string; primary?: boolean; danger?: boolean }[];
  resolve: (v: string | null) => void;
}

export const useModal = create<{ modal: ModalSpec | null }>(() => ({ modal: null }));

export function askInput(title: string, value = "", opts: { message?: string; placeholder?: string } = {}): Promise<string | null> {
  return new Promise((resolve) => useModal.setState({ modal: { kind: "input", title, value, ...opts, resolve } }));
}

export function askConfirm(title: string, message: string, buttons: ModalSpec["buttons"] = [{ label: "Cancel", value: "cancel" }, { label: "OK", value: "ok", primary: true }]): Promise<string | null> {
  return new Promise((resolve) => useModal.setState({ modal: { kind: "confirm", title, message, buttons, resolve } }));
}

export function closeModal(value: string | null) {
  const m = useModal.getState().modal;
  useModal.setState({ modal: null });
  m?.resolve(value);
}
