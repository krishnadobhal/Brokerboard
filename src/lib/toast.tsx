import { Toaster, sileo, type SileoOptions } from "sileo";

const ID = "toasts";
type Kind = "error" | "warning" | "success" | "info";
/** Dark pill per kind (tinted fill, light text) so title and description read in every theme. */
const FILL: Record<Kind, string> = { error: "#3a1519", warning: "#3a2a0c", success: "#10301f", info: "#16213d" };
const LOOK: SileoOptions = { styles: { title: "!text-[#ffffff]", description: "!text-[#e4e2dc]" } };

/** Popover layer: a native modal <dialog> sits in the top layer and would hide a normal fixed toast. */
export const ToastHost = () => (
  <div id={ID} popover="manual" className="m-0 p-0 border-0 bg-transparent overflow-visible w-0 h-0 inset-auto">
    <Toaster position="top-center" options={LOOK} />
  </div>
);
/** Toast above any open dialog: re-show the layer so it is the topmost one. */
const show = (kind: Kind) => (o: SileoOptions) => {
  const el = document.getElementById(ID);
  if (el?.showPopover) (el.hidePopover(), el.showPopover());
  sileo[kind]({ fill: FILL[kind], ...o });
};
export const toast = { error: show("error"), warning: show("warning"), success: show("success"), info: show("info") };
export const toastError = toast.error;
