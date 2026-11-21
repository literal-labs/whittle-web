# Five-hour goal for Whittle

Build a browser demo where a first-time user can disconnect, ask a question across private documents, and verify the answer for themselves. Make document preview, citations, and visible tool use feel like natural parts of chat. Give curious users a way to see how inference works on their device. Preserve Whittle’s warm, low-bit, hand-carved aesthetic and refine it wherever the design gets in the way.

**Use this as the release test.** A colleague opens a sample itinerary and fare table, changes a price, disconnects, and asks, “Which train gets me there before my meeting, and what will it cost for three people?” Whittle reads both sources, calls the calculator, and cites the departure and fare. Clicking either citation opens the exact evidence. Changing the fare and asking again produces the revised total. Aim for a first-time user to complete this in 90 seconds after the model is ready, without coaching.

## What to build

1. **Make documents a first-class workspace.** Let users add several supported files, see which ones are available to the model, preview them before asking, and remove or replace them. Give tables a readable grid, preserve useful document structure, and make citations open the relevant passage, row, or PDF page with the evidence highlighted. Preserve the draft, conversation, and reading position as users move between source and answer. Use the same preview for the sample challenge and the user’s own files.

2. **Make answers across files trustworthy.** Whittle should combine evidence from multiple documents and use local tools when the question calls for them. Keep a compact record of what actually ran, whether the app or model initiated it, and what it returned. If sources disagree, surface both. If a necessary fact is missing, identify it. Replacing a file must affect the next answer, and earlier citations must remain truthful about which version supported the original reply.

3. **Make offline use something people can prove.** Offer an optional, short challenge from ordinary chat. Let users inspect and edit a sample fact, disconnect, ask again, and open the evidence offline. Explain each step at the point of action. Show what is saved locally and what still needs downloading. Verify the complete journey in a fresh browser profile with the HTTP origin shut down.

4. **Let curious users inspect real inference.** Make the animated W an accessible entry point to an optional inspector. Show prompt processing, time to the first visible word, and draft-token proposals and acceptances where the active runtime exposes them. Let users replay a short segment slowly, with plain-language explanations of what they are seeing. Every displayed event or measurement must come from that reply. Keep ordinary chat uncluttered and keep instrumentation overhead low.

5. **Build a local evaluation set from real failures.** Include the wrong *Harry Potter* title, the incomplete ModelMill invitation guide, two sources with conflicting dates, a missing fact, a revised fare, tools switched off, and a failed or cancelled read. Check retrieval, tool execution, citation targets, and answer correctness separately. Cover both Thinking settings. Keep the checks reproducible and use failures to guide fixes.

## How to work

Start by recording the current behavior. Explore different implementations and go below framework abstractions wherever that materially improves the experience. Keep all inference, document handling, retrieval, and tool execution on device. Leave throughput benchmarking paused.

**Design audits are part of delivery.** Walk the current journey before changing it. After the first working implementation, do a UX audit by completing the challenge from a cold start using only what the interface tells you. Fix the points where a user has to guess. Then do a visual and accessibility audit at desktop and narrow widths, including keyboard use, focus, contrast, reduced motion, and loading or failure states. Repeat the journey after the fixes. Pay particular attention to the transition from an answer to its evidence and back to the conversation.

Keep a concise log of decisions, experiments, failures, fixes, and verification. At the end of five hours, deliver the working demo, links to the chat and sample challenge, the evaluation results, and any remaining limitations. Prioritize one polished end-to-end journey, with all five capabilities working together.
