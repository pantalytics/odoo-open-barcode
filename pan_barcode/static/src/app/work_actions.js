import { Component } from "@odoo/owl";
import { SignatureDialog } from "@web/core/signature/signature_dialog";
import { _t } from "@web/core/l10n/translation";

/** What can be done with a document besides scanning it: print, scrap and sign. The work screen has the rest. */
export class WorkActions extends Component {
    // -- printing ------------------------------------------------------------------------------

    /** What Odoo can print of it now; with one thing there is nothing to choose. */
    async printMenu() {
        this.state.menu = false;
        if (this.state.finished || !this.work.document.open || (await this.booked())) {
            await this.call("print_choices", [this.props.model, this.props.id], (choices) => this.askPrint(choices));
        }
    }

    askPrint(choices) {
        if (!choices.length) {
            return this.say("wrong", _t("There is nothing to print."));
        }
        if (choices.length === 1) {
            return this.printChoice(choices[0].name);
        }
        const pick = (name) => () => {
            this.state.question = null;
            return this.printChoice(name);
        };
        const buttons = choices.map(({ name, label }) => ({ label, pick: pick(name) }));
        this.state.question = { title: _t("Print"), lines: [], choices: buttons, yes: () => buttons[0].pick() };
    }

    async printChoice(name) {
        await this.call("print_choice", [this.props.model, this.props.id, name], (action) => this.action.doAction(action));
    }

    async printSlip() {
        if (this.counting) {
            return this.say("wrong", _t("Not for a count"));
        }
        if (this.state.finished || !this.work.document.open || (await this.booked())) {
            await this.printChoice("slip");
        }
    }

    // -- scrap ---------------------------------------------------------------------------------

    startScrap() {
        this.state.menu = false;
        return this.enqueue(() => {
            const { busy, question, choose, keypad } = this.state;
            return this.closed || busy || question || choose || keypad ? null : this.scrapNow();
        });
    }

    /** After Validate the goods are somewhere else: ask what is where, and come back here when it is scrapped. */
    async scrapNow() {
        if (this.counting) {
            return this.say("wrong", _t("Not for a count"));
        }
        const { finished } = this.state;
        if (finished) {
            if (!this.work.scrapsAfter) {
                return this.say("wrong", _t("There is nothing to scrap"));
            }
            if (!(await this.reload())) {
                return;
            }
            this.afterScrap = finished;
            this.state.finished = null;
        }
        this.show(this.work.startScrap());
    }

    scrapCurrent() {
        return this.enqueue(() => this.work.scraps && !this.state.question && !this.state.keypad && this.show(this.work.scrapItem({ product: this.work.current })));
    }

    closeKeypad() {
        this.state.keypad = null;
        this.endScrap();
    }

    endScrap() {
        const { keypad, question } = this.state;
        if (this.afterScrap && !this.work.scraps && !keypad && !question) {
            this.state.finished = this.afterScrap;
            this.afterScrap = null;
        }
    }

    // -- signature -----------------------------------------------------------------------------

    sign() {
        this.state.menu = false;
        if (this.state.busy) {
            return;
        }
        const { document } = this.work;
        if (!document.sign) {
            return this.say("wrong", _t("%s cannot be signed.", document.name));
        }
        const signing = _t("Signing…");
        const stop = () => {
            if (this.state.busy === signing) {
                this.state.busy = "";
            }
        };
        this.state.busy = signing;
        const upload = async ({ signatureImage }) => {
            stop();
            if (this.state.finished || !document.open || (await this.booked())) {
                await this.call("sign", [this.props.model, this.props.id, signatureImage.split(",")[1]], () => {
                    this.work.document.sign = false;
                    this.draw();
                    this.say("ok", _t("%s is signed", document.name));
                });
            }
        };
        const nameAndSignatureProps = { mode: "draw", displaySignatureRatio: 3, signatureType: "signature", noInputName: true };
        this.dialog.add(SignatureDialog, { defaultName: document.partner || "", nameAndSignatureProps, uploadSignature: upload }, { onClose: stop });
    }
}
