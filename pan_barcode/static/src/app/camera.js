import { Component, onMounted } from "@odoo/owl";
import { BarcodeVideoScanner, isBarcodeScannerSupported } from "@web/core/barcode/barcode_video_scanner";
import { _t } from "@web/core/l10n/translation";

/** The camera of Community's own scanner, over the upper part of the screen. It stays open. */
export class Camera extends Component {
    static template = "pan_barcode.Camera";
    static components = { BarcodeVideoScanner };
    static props = { onScan: Function, onError: Function, close: Function };

    setup() {
        this.supported = isBarcodeScannerSupported();
        this.last = { code: "", at: 0 };
        onMounted(() => {
            if (!this.supported) {
                const secure = window.isSecureContext;
                this.props.onError(secure ? _t("This device has no camera to scan with.") : _t("The camera needs a secure connection (https)."));
            }
        });
    }

    onResult(code) {
        // The same label in view is one scan; hold it again after a moment to count it again.
        const now = Date.now();
        const again = code === this.last.code && now - this.last.at < 1500;
        this.last = { code, at: now };
        if (!again) {
            this.props.onScan(code);
        }
    }
}
