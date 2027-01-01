# Changelog

## Unreleased

## 0.4.2 (2027-01-01)

- **Cleaner edges in wiggles,** in the preview and in exports. Thin outlines that stayed behind next to an object, dark streaks and torn blurry edges are mostly gone.
- The network that finishes exported wiggles is replaced by a second version. It now also corrects the outline of the object in front, and it was trained on real neighbouring camera views. On 81 scenes it never saw, the error around edges is 5 to 14% lower than with 0.4.1. It is as large as before (3 MB) and exports take as long.

## 0.4.1 (2026-12-30)

- Exported wiggles are finished by a small network of Flashnack's own (3 MB), which corrects the paint behind edges. On test scenes the error in those parts drops by 5%. Exports take a few seconds longer; the preview is unchanged.

## 0.4.0 (2026-12-30)

- **Wiggle:** turn any photo into a wigglegram, the loop that four-lens 3D cameras make. A depth model (Depth Anything V2 Small, 27 MB, downloaded on first use) runs in the browser; Flashnack then builds the four views, paints in what was hidden behind the edges, and develops each view on its own with the look and its own grain. With Depth, Speed, 4 lenses or Smooth, and a point that stays still. Exports as MP4 or GIF, also inside a roll's zip. Works offline after the first use.
- **3D photos in camera mode:** switch on 3D, press the shutter and slide sideways. Flashnack picks evenly spaced frames, takes out the shake and lines them up on the subject.
- **Faster without WebGPU:** the slowest loops of the CPU renderer (chroma noise reduction, blurs, colour fringing) now run in Rust, compiled to WebAssembly. A full render on an M4 goes from about 8 s to 2 s, with the same picture. Browsers that cannot load it keep using JavaScript.
- **Faster halation and blurs:** a full Disposable render without WebGPU takes about 10% less time again, with exactly the same picture.

## 0.3.0 (2026-12-20)

- **Photo-real ONE35 V2:** the 3D camera is rebuilt in Forma from the shop's product photos (`npm run model`): a rounded body with a mould seam, a band that wraps it, a lofted grip with leatherette, a stepped lens with coated glass, a ribbed flash with a chrome reflector and xenon tube, a knurled winder, the viewfinder, switch, LED, USB-C port and strap slots. Crystal bodies are hollow shells with the parts inside.
- **Path traced:** when the camera is still, three-gpu-pathtracer renders it under a Poly Haven studio light on grey paper, with depth of field; dragging draws it live and it sharpens again when let go. Slow or software GPUs keep the ordinary renderer, and so do the two crystal colours for now (path tracing can turn their clear shells almost black in Chromium on a Mac).
- **Start screen:** a larger product photo of the camera that shows at once (a finished render), with the live 3D underneath once touched. It no longer spins by itself.
- The model, light and poster are kept offline like the rest of the app.

## 0.2.0 (2026-11-23)

- **Film looks:** the six Flashback app looks (Gold, Classic, Dispo, Beta, Cine, Retro Haze), 16 popular film and era looks, and a search over 359 looks with decade, kind and feel words (`y2k`, `80s`, `polaroid`, `b&w`…) and chips. Sources: t3mujinpack (MIT), Pat David's RawTherapee set (CC BY-SA 4.0), CSSgram (MIT) and Flashnack's own era looks. Film looks run after the tone curve on display colours, with a strength slider.
- **Offline:** a service worker keeps the app, the Flashback and popular looks and the samples after the first visit; other looks are kept once used.
- **Camera mode:** shoot with the device camera through a Flashback-style body: live look preview, look dial, winder, 27-frame counter, flash switch (torch or screen flash), exposure wheel, front/back camera and a no-screen mode. Shots join the roll.
- **3D ONE35 V2:** a model built in code that turns on the start screen; the full view has a working shutter, flash switch with ready light, winder, LCD counter and all eight colours.
- The five LoFi Logic looks render exactly as in 0.1.0.

## 0.1.0 (2026-11-09)

First version.

- Opens Flashback ONE35 V2 DNGs, V1 negative zips (or loose negatives), other RAWs through LibRaw, and JPEG/PNG.
- The five LoFi Logic looks with its full effect stack, rendered in WebGPU; matches the desktop app to within 1e-5 on V2 DNGs.
- CPU renderer in a worker for browsers without WebGPU.
- Exposure, warmth, tint and push/pull per photo; fine-tune sliders per look, remembered in the browser.
- Film strip with skip ticks, hold to compare, zoom and pan, rotate, copy and paste settings, zen mode with drag gestures.
- Export to a zip of JPEGs (quality 95) with LoFi Logic's file names.
- Two sample photos to try it without your own.
