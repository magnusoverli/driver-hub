import { m } from '#lib/paraglide/messages.js';

const reasons: Record<string, () => string> = {
	no_device_report: m.reader_no_device_report,
	incomplete_coverage: m.reader_incomplete_coverage,
	identity_recheck_failed: m.reader_identity_recheck_failed,
	authentication_failed: m.reader_reason_authentication_failed,
	insufficient_visibility: m.reader_reason_insufficient_visibility,
	timeout: m.reader_reason_timeout,
	inventory_unavailable: m.reader_unavailable,
	trust_unavailable: m.reader_reason_trust_unavailable,
	invalid_response: m.reader_reason_invalid_response,
	https_required: m.reader_reason_https_required
};

/** Why the VideoIPath status reader has no answer, as a clause that fits inside a sentence. */
export function readerReason(reason: string) {
	return reasons[reason]?.() ?? reason.replaceAll('_', ' ');
}
