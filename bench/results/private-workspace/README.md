# Offline workspace release check

The release check starts Chrome with an empty profile, saves Whittle 9B and two Wikipedia editions, stops the HTTP origin, switches Chrome offline and reopens the demo. It uses the ordinary composer, tool log and source reader throughout. [Machine-readable results](checks.json)

| Question or action | What the check verifies |
| --- | --- |
| Which train gets three people to the meeting? | Whittle reads both files. The calculator runs. The answer chooses Juniper. The schedule link opens its departure line and the price link opens its fare row. Editing £21 to £27 changes the total from £63 to £81. The earlier citation still opens £21. |
| How do I invite users into ModelMill? | The first question triggers a read. The answer includes all six steps in order, including the invitation destination, role and final confirmation. |
| When and where is the Cedar workshop? | The answer cites both conflicting notices, reports both dates and identifies the missing room number. Turning off Local tools produces a reply without a tool receipt or a source link. |
| What is total internal reflection? What is the plot of *Chamber of Secrets*? | The exact article ranks first and the model receives its passage. Each answer cites the article and that citation opens offline. Failed and cancelled searches keep the draft. |
| What platform does my PDF specify? | The answer links to the exact passage on page two. Switching to the original page renders the PDF locally with a visible highlight. |
| Open, edit and replace a source | The checks cover Word and OpenDocument headings and tables, quoted multiline spreadsheet cells, reading position, an unfinished message and protection for unsaved cell edits. Failed imports preserve the original set of files. |

The train, ModelMill, conflicting notices, missing fact, tools-off and Wikipedia cases run with Thinking both off and on. During the train exchange the test also checks that citations appear while text is streaming. It opens the W inspector, verifies this reply’s observed timing and plays the decoder recording. A separate check reopens an older reply’s inspector.

The reader was exercised with keyboard input at 320, 390, 768 and 1280 CSS pixels. Enter opened the chosen source and Escape returned focus to it. The suite also checks text contrast, reduced motion and Markdown streaming. [Desktop evidence view](screens/evidence-1280.png) · [Narrow evidence view](screens/evidence-390.png) · [Inference inspector](screens/inspector-1280.png)

The timings in the JSON start after model readiness and use scripted interactions on the test Mac. First-time human completion of the 90-second challenge remains unmeasured. The PDF reader uses selectable text. Image-only scans require OCR before import.

On the Apple M2 Pro the first answer and both citation checks took 10.7 seconds with Thinking off and 23.2 seconds with it on. Including the revised fare, the old citation and the inspector replay took 21.2 and 48.8 seconds respectively. Chrome recorded zero external requests and zero browser exceptions. The ModelMill answers included all six actions, though both repeated the destination-picker instruction. Nine additional ordinary-chat checks passed. [Interactive chat results](interactive.json)
