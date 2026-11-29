import { outgoingEmailSchema } from "../src/ports/email-sender.port.ts";
import type { EmailSender, OutgoingEmail } from "../src/ports/email-sender.port.ts";

export class FakeEmailSender implements EmailSender {
    readonly sent: OutgoingEmail[] = [];

    async send(message: OutgoingEmail): Promise<void> {
        this.sent.push(outgoingEmailSchema.parse(message));
    }
}
