# 3D World — planeta diorama

Pequeño planeta "diorama" en Three.js (`WebGPURenderer` + TSL): pasto afelpado por shell texturing, río turquesa con cáusticas, barquito de papel, flores, arbustos, rocas y nubes esponjosas. Fallback automático a WebGL2.

```bash
npm install
npm run dev
```

Requiere Node 18+ (probado con Vite 6).

## Parámetros de URL
- `?seed=N` abre el mundo generado con la semilla `N` (0 o sin parámetro = mundo por defecto).
- `?webgl` fuerza el backend WebGL2.
- `?auto=off` desactiva la calidad adaptativa (baja pixel ratio / capas si no llega a ~50 fps).

## Panel (lil-gui)
- **Mundo**: nuevo mundo aleatorio, semilla manual, volver al mundo por defecto, copiar enlace.
- **Pasto**: capas, densidad, altura, viento, colores, suavizado anti-ruido, reacción al cursor.
- **Escena**: cielo, rotación, bloom, exposición.
- **Agua**: presets + color/profundidad, cáusticas, olas, reflexión, refracción, subsurface scattering, espuma/anillos, burbujas y material físico.
- **Nubes**: presets + opacidad, suavidad, abultado (ruido), bordes deshilachados, sombreado, tamaño, deriva.

Pasa el cursor por el pasto para apartarlo.

## Módulos (`src/`)
| archivo | contenido |
|---|---|
| `planet.js` | generador de mundo por semilla, curva del río, `riverSDF` / `riverMask` en TSL, horneado del campo a textura, versión JS para colocar objetos |
| `grass.js` | shells instanciadas del pasto (1 draw, alpha-to-coverage) y `createFurBlobs` (copa del árbol y arbustos), interacción con el cursor |
| `water.js` | superficie del agua (profundidad, cáusticas, fresnel, SSS, destellos, espuma, anillos del barco) y burbujas |
| `tree.js` | tronco curvado, ramas, copa de felpa |
| `flora.js` | arbustos, brotes, flores instanciadas y florecitas tipo chispa |
| `props.js` | rocas deformadas y barco de origami |
| `sky.js` | degradado `backgroundNode`, nubes configurables y escena de entorno para PMREM |
| `main.js` | renderer, cámara, luces, `RenderPipeline` + bloom, regeneración de mundos, lil-gui |
