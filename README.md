# Ideogram 4 Autoprompter App

A local dark-theme web app that turns text or an uploaded image into an Ideogram 4 structured `json_prompt` with editable bounding boxes.

## What it does

- Generates Ideogram 4 JSON prompts from text, or from text plus a reference image.
- Uses Google AI Studio / Gemini or OpenRouter vision-capable chat models.
- Fetches image-capable models for the selected API provider.
- Lets you manually enter any model ID for Google AI Studio/Gemini or OpenRouter. The manual model ID overrides the fetched dropdown when filled.
- Supports a custom system prompt.
- Supports Standard and Detailed prompting modes.
- Detailed mode asks the model for longer descriptions and many more bbox elements.
- Uses Ideogram 4 bbox order: `[y_min, x_min, y_max, x_max]`.
- Exports integer bbox coordinates on a `0-1000` grid by default.
- Lets you set custom width/height and automatically converts it to an aspect ratio.
- Lets you type a custom aspect ratio and adjusts the height from the current width.
- Lets you use the uploaded image ratio or uploaded image resolution.
- Shows the full image using contain-fit, never crop-fit.
- Restricts generated/editable boxes to the real image content area by default, so boxes are not placed in black letterbox/pillarbox areas.
- Supports drag-and-drop image upload.
- Exports the final Ideogram `json_prompt` as a local `.json` file.
- Exports/imports a full project file including settings and uploaded image data.

## Requirements

- Node.js 18 or newer.
- A Google AI Studio API key or OpenRouter API key for model generation.

No npm dependencies are required.

## Run

```bash
cd ideogram4-autoprompter-app
npm start
```

Then open:

```text
http://localhost:8787
```

## Basic workflow

1. Pick Google AI Studio / Gemini or OpenRouter.
2. Paste the API key.
3. Click **Fetch image-capable models** and choose a model, or type a model ID manually.
4. Type your prompt.
5. Optionally drag an image onto the upload area.
6. Choose Standard or Detailed mode.
7. Choose custom resolution/aspect ratio, or use the uploaded image ratio/resolution.
8. Click **Estimate layout and write prompt**.
9. Edit boxes on the canvas or in the Elements panel.
10. Click **Export prompt** to save the Ideogram 4 `json_prompt`.

## Notes

- API keys are kept in the browser and sent only to the local Node server for the current request. They are not written to exported prompt/project files.
- For Ideogram 4 generation, paste or pass the exported JSON object as `json_prompt`, not as a plain text prompt.
- The included **Local draft** button is only a no-API test layout generator. Use Gemini/OpenRouter for real autoprompting.
- Gemini manual IDs can be entered with or without the `models/` prefix, for example `gemini-2.5-flash` or `models/gemini-2.5-flash`.
- OpenRouter manual IDs should use OpenRouter's provider/model format, for example `openai/gpt-oss-120b:free`.


## v1.0.3

- Fixed canvas zoom/jump when adding or deleting boxes. Box list edits now redraw the overlay without recalculating the canvas viewport.
- Added grid min-width guards so the output/elements panel cannot resize the canvas column.
