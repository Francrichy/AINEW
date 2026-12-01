# LTX-2.5 licensing and commercial-readiness checklist

**Status: review required — not legal advice.** This document records a pre-deployment review of the official LTX-2.x Community License Agreement as amended November 11, 2026, and the current LTX-2.5 Hugging Face model page. It is not an acceptance of the license and does not authorize commercial deployment.

## What the published terms say

- The LTX-2.5 model weights are licensed under the LTX-2.x Community License Agreement, not Apache 2.0. The LTX inference source code identified as Apache Code is licensed separately under Apache 2.0; that does not remove the model-weight license obligations.
- The published model page describes no-cost commercial/production use for entities with annual revenue below USD 10 million. The agreement defines an Entity to include subsidiaries, affiliates, and companies under common Control; revenue thresholds are assessed collectively across those entities.
- An Entity with annual revenue of at least USD 10 million needs a paid Commercial Use Agreement for commercial use.
- The agreement expressly contemplates remote third-party access such as SaaS, but imposes conditions. Customer/user agreements must make the use restrictions and Acceptable Use Policy enforceable, users must be notified, and a copy of the agreement must be provided where required.
- The agreement restricts use in products or services that directly compete with Lightricks' commercial products or services, or are designed to replace/substitute its offerings, unless a separate commercial license is obtained.
- Safety, content-provenance, watermarking, and disclosure features must not be removed, disabled, altered, or circumvented. Users must be required to comply with the restrictions.
- The model page is gated. Hugging Face says that selecting “Agree and Access” shares contact details with Lightricks; its displayed notice says those details may be used for marketing/targeted ads, with an opt-out route.

## Mlimani-specific gates before commercial use

1. **Revenue threshold:** Confirm the annual revenue of the relevant legal entity and all subsidiaries, affiliates, and entities under common Control. Do not assume that one project's revenue is the only amount counted.
2. **Potential product competition:** Mlimani Studio plans to offer AI video generation to customers. Because the license restricts products/services that directly compete with or substitute for Lightricks' commercial offerings, obtain written clarification from Lightricks or qualified counsel before offering this as a paid customer-facing feature. This is a material unresolved question; do not assume the under-USD-10M threshold alone clears it.
3. **Customer terms:** Before enabling customers, incorporate the required restrictions and Acceptable Use Policy into enforceable customer terms and provide the license copy/notices required by the agreement.
4. **Transparency:** Preserve any model-provided safety, provenance, watermarking, and disclosure functions. Add clear AI-generated-content notices where required.
5. **Hugging Face access:** An authorized account holder must personally review the gating notice and decide whether to accept it. Do not put Hugging Face credentials or tokens in Git or chat.
6. **Version tracking:** Recheck the current license and Acceptable Use Policy before each production release; the agreement says the applicable AUP version can change.

## Current pilot decision

- Keep the RunPod worker isolated and disabled by default.
- Do not expose it to customers, charge for LTX-generated clips, or merge it into production until the above questions are resolved.
- Technical CI success is not a license approval or production authorization.

## Official sources reviewed

- LTX-2.5 model page: https://huggingface.co/Lightricks/LTX-2.5
- LTX-2.x Community License Agreement: https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2_x
- Hugging Face gated-model access and privacy behavior: https://huggingface.co/docs/hub/models-gated

Review date: 2026-12-01.
