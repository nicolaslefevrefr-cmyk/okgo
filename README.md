# Pros / Cons AI

Web app (PWA) to compare two options: name the two columns after your options (e.g. "Leave" / "Stay"), place each argument under the option it supports, reply to points (a reply can move a point to another column, shown by an arrow), and get an LLM's opinion (overall analysis + feedback on each point). An optional neutral column can be shown or hidden. JSON import/export.

**AI**: pick a provider in the menu (Gemini, Groq, OpenRouter or any OpenAI-compatible service) and paste your API key. The key stays in the browser and is never included in the JSON export. The project description and the decision to make are sent with the board to help the model.

**Deploy on GitHub Pages**: push the contents of this folder to the root of a repository, then Settings → Pages → choose the branch. The icons in `icons/` are placeholders.
