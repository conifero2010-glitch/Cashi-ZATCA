import type { ActivationVerifiers } from "../utils/passwordActivation";

declare const __CASHI_RELEASE_TRUST__: { licensePublicKey: string; updatePublicKey: string; manifestUrl: string };
declare const __CASHI_ACTIVATION_VERIFIERS__: ActivationVerifiers | null;

// Replaced at packaging time from an owner-approved PUBLIC trust configuration.
export const releaseTrust = typeof __CASHI_RELEASE_TRUST__ === "undefined" ?
  { licensePublicKey: "", updatePublicKey: "", manifestUrl: "" } : __CASHI_RELEASE_TRUST__;
export const activationVerifiers = typeof __CASHI_ACTIVATION_VERIFIERS__ === "undefined" ? null : __CASHI_ACTIVATION_VERIFIERS__;
