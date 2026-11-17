# BOOKLY — Frontend

Frontend de BOOKLY, una aplicación web para la gestión de citas de salones de belleza y barberías. El mismo frontend se empaqueta como aplicación Android mediante Capacitor.

## Stack

- SvelteKit 2 y Svelte 5
- TypeScript y SCSS
- Vite 5
- Capacitor 8 para Android
- Playwright para pruebas E2E

## Inicio rápido

```bash
npm install
npm run dev
```

La aplicación web queda disponible en `http://127.0.0.1:5173`.

El frontend espera que el backend esté disponible en `http://localhost:18080` durante el desarrollo. Para cambiar esta ruta, crea un `.env.local` en la raíz:

```env
VITE_PROXY_TARGET=http://localhost:18080
```

Consulta la [guía de comandos](docs/guides/comandos.md) para desarrollo web, Android, pruebas, MFA y diagnóstico.

## Comandos principales

```bash
npm run dev              # servidor web de desarrollo
npm run build            # build web de producción
npm run check            # validaciones TypeScript y Svelte
npm run test:e2e         # pruebas E2E
npm run android:apk      # APK debug
npm run android:apk:release
```

## Documentación

La documentación está organizada por tema en `docs/`:

| Ruta | Contenido |
|---|---|
| [`docs/guides/`](docs/guides/) | Comandos de uso diario y referencias rápidas |
| [`docs/development/`](docs/development/) | Desarrollo con celular y pruebas E2E |
| [`docs/mobile/`](docs/mobile/) | Android, APK, testing y UI/UX móvil |
| [`docs/design/`](docs/design/) | Contrato de diseño y manifiesto visual |
| [`docs/presentation/`](docs/presentation/) | Guion, diseño y artefactos de presentación |
| [`docs/archive/`](docs/archive/) | Documentos históricos o de planificación |

### Guías principales

- [Comandos del proyecto](docs/guides/comandos.md)
- [Desarrollo contra un celular real](docs/development/celular.md)
- [Pruebas E2E](docs/development/tests-e2e.md)
- [APK Android, testing y UI/UX](docs/mobile/apk-android.md)

## Variables de entorno

### Desarrollo web

El navegador usa rutas relativas (`/api/v1`) y Vite las envía al backend mediante el proxy configurado en `vite.config.js`.

```env
# .env.local (opcional)
VITE_PROXY_TARGET=http://localhost:18080
```

### Build Android

El APK no dispone del proxy de Vite, por lo que necesita una URL absoluta en `.env.android`:

```env
# Dispositivo físico con adb reverse
VITE_API_URL=http://localhost:18080/api/v1

# Emulador de Android
# VITE_API_URL=http://10.0.2.2:18080/api/v1
```

No subas al repositorio archivos `.env.local` que contengan secretos. Las variables `VITE_*` quedan incorporadas al bundle del navegador y no deben usarse para guardar credenciales.

## Estructura principal

```text
frontend/
├── docs/                  # documentación organizada
├── presentacion-bookly/   # código fuente de la presentación
├── resources/             # recursos para iconos y splash nativos
├── scripts/               # utilidades de desarrollo Android y MFA
├── src/                   # aplicación SvelteKit
├── static/                # recursos estáticos y fuentes
├── tests/e2e/             # suite Playwright
├── capacitor.config.ts
├── package.json
└── vite.config.js
```
