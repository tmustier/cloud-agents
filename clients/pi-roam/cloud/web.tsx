import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CloudIcon, Components, componentOf, pageHold, thingPage } from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { Approvals as ApprovalCards } from "./approvals.tsx";
import { ConnectionSettings, SETTINGS_READ } from "./connection-settings.tsx";
import { CloudMachine, ConnectionKind } from "./contract.ts";
import { Approvals } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { cloudPlugin } from "./plugin.ts";
import { cloudRequestForms } from "./request-forms.tsx";
import { ShownBelow } from "./session-shown.tsx";
import { TidyRequests } from "./waiting-requests.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, ConnectionKind, {
		title: messages.message("kindTitle"),
		icon: CloudIcon,
		views: [],
		configuration: true,
		settings: { component: ConnectionSettings, read: SETTINGS_READ },
	});
	thingPage(self, CloudMachine, {
		title: messages.message("machineTitle"),
		icon: CloudIcon,
		views: [],
		configuration: true,
	});
	pageHold(self, TidyRequests);
	composerPart(self, { slot: "below", part: cloudPlugin.id("shown"), component: ShownBelow });
	cloudRequestForms(self);
	self.contribute(Components, [componentOf(Approvals, ApprovalCards)]);
	self.contribute(Translations, messages.translations);
});
