import { Component, onMounted, onWillUnmount } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { standardActionServiceProps } from "@web/webclient/actions/action_service";
import { useService } from "@web/core/utils/hooks";
import { Taps } from "../core/tap";
import { Home } from "./home";
import { Transfers } from "./transfers";
import { WorkScreen } from "./work_screen";

/** Which screen, from its name in the address: a reload and the back button of a phone keep working. */
export function readScreen(name) {
    const [, model, id, requested] = /^([a-z._]+)-(\d+)(-requested)?$/.exec(name || "") || [];
    if (model === "type") {
        return { screen: "type", id: Number(id) };
    }
    return model ? { screen: "work", model, id: Number(id), requested: Boolean(requested) } : { screen: "home" };
}

export class BarcodeApp extends Component {
    static template = "pan_barcode.App";
    static components = { Home, Transfers, WorkScreen };
    static props = { ...standardActionServiceProps };
    static path = "barcode";
    static target = "fullscreen";

    setup() {
        this.taps = new Taps();
        const barcode = useService("pan_barcode");
        const name = this.props.action.params?.screen;
        this.screen = readScreen(name);
        barcode.wait();
        // The barcode service writes a scanner's keys into a button that has the focus: a space in a
        // code, or Enter, would press it.
        const letGo = (ev) => ev.target.closest?.(".o_pan_barcode button") && document.activeElement?.blur?.();
        onMounted(() => {
            document.addEventListener("click", letGo);
            this.timer = setTimeout(() => name && this.props.updateActionState?.({ screen: name }));
        });
        this.rename = (screen) => this.props.updateActionState?.({ screen });
        onWillUnmount(() => {
            clearTimeout(this.timer);
            document.removeEventListener("click", letGo);
        });
    }

    /** Before anything else hears of it. A key that presses a button is no tap. */
    onTap(ev) {
        const on = ev.target.closest("label") || ev.target.closest("button, a, input, select") || ev.target;
        if (ev.detail && this.taps.isStray({ x: ev.clientX, y: ev.clientY, at: ev.timeStamp, on })) {
            ev.preventDefault();
            ev.stopPropagation();
        }
    }
}

registry.category("actions").add("pan_barcode.app", BarcodeApp);
