## [3.1.0](https://github.com/AlexSwensen/sheafly/compare/v3.0.0...v3.1.0) (2026-12-10)

### Features

* add profile menu and account settings ([72f8fab](https://github.com/AlexSwensen/sheafly/commit/72f8fab796d70a81b966417a55f77465372d1c81))

### Bug Fixes

* order profile refresh under auth lock and ignore unrelated storage events ([69c9351](https://github.com/AlexSwensen/sheafly/commit/69c9351f7e69c8491bc3b5b93c4d4cb8810454f4))

## [3.0.0](https://github.com/AlexSwensen/sheafly/compare/v2.0.0...v3.0.0) (2026-12-09)

### ⚠ BREAKING CHANGES

* HTTPS replaces HTTP by default; reverse proxies must set HTTPS_ENABLED=false.

### Features

* serve HTTPS by default ([1098577](https://github.com/AlexSwensen/sheafly/commit/1098577395e68024c07163a34c023a9b1c223c71))

### Bug Fixes

* harden local HTTPS lifecycle ([1b399ca](https://github.com/AlexSwensen/sheafly/commit/1b399cafb7e5207135aa8c2a5f2b1975c1d326e6))

## [2.0.0](https://github.com/AlexSwensen/sheafly/compare/v1.4.3...v2.0.0) (2026-12-09)

### ⚠ BREAKING CHANGES

* Existing bearer sessions are invalidated; users must sign in again.

### Features

* migrate authentication to Better Auth ([25df9b7](https://github.com/AlexSwensen/sheafly/commit/25df9b74fbd8a0390f813a7f1bd9b87f635cef4e))

### Bug Fixes

* address authentication review feedback ([4518183](https://github.com/AlexSwensen/sheafly/commit/4518183fe655251edf649e7ed7051047b28d7e7e))
* guard recovery and sync lifecycle races ([69cfc55](https://github.com/AlexSwensen/sheafly/commit/69cfc557845e89797be70adc5b473f9d85cf39e5))
* handle offline logout and recovery races ([12549e1](https://github.com/AlexSwensen/sheafly/commit/12549e195297171976861a7b8f529a4cce6dd146))
* harden auth session transitions ([a790d31](https://github.com/AlexSwensen/sheafly/commit/a790d3145c4a4f4553e6d4d44eacb26a71d2b575))

## [1.4.3](https://github.com/AlexSwensen/sheafly/compare/v1.4.2...v1.4.3) (2026-11-27)

### Bug Fixes

* template structure ([d59c488](https://github.com/AlexSwensen/sheafly/commit/d59c4880116ad6a4e81c6b611db23efb73d7a9ac))

## [1.4.2](https://github.com/AlexSwensen/sheafly/compare/v1.4.1...v1.4.2) (2026-11-27)

### Bug Fixes

* template structure ([7369228](https://github.com/AlexSwensen/sheafly/commit/7369228f958a9eedfae2909bf371e769578b3f83))

## [1.4.1](https://github.com/AlexSwensen/sheafly/compare/v1.4.0...v1.4.1) (2026-11-27)

### Bug Fixes

* add a sheafly ca_profile.xml for unraid community applications ([0843a82](https://github.com/AlexSwensen/sheafly/commit/0843a825e546468742f71ba569347149d28c6bb7))

## [1.4.0](https://github.com/AlexSwensen/sheafly/compare/v1.3.1...v1.4.0) (2026-11-10)

### Features

* **emoji:** add comprehensive emoji picker and document insertion ([2ba2144](https://github.com/AlexSwensen/sheafly/commit/2ba2144f6e9aa402aeb241f3c25f66ade427508f))

## [1.3.1](https://github.com/AlexSwensen/sheafly/compare/v1.3.0...v1.3.1) (2026-11-06)

### Bug Fixes

* **codesplitting:** vendor files are codesplit and cached client side ([4cba031](https://github.com/AlexSwensen/sheafly/commit/4cba031118ff64d3f446202f51aa77663c99b225))

## [1.3.0](https://github.com/AlexSwensen/sheafly/compare/v1.2.6...v1.3.0) (2026-11-06)

### Features

* **notes:** add ability to duplicate an existing note ([484fd50](https://github.com/AlexSwensen/sheafly/commit/484fd50ebc0757189b4fbefd5697156a45baadb3))

## [1.2.6](https://github.com/AlexSwensen/sheafly/compare/v1.2.5...v1.2.6) (2026-11-05)

### Bug Fixes

* **prettier:** add formatting checks and rule enforcement ([95228df](https://github.com/AlexSwensen/sheafly/commit/95228dfe3cf1b92a3a88e301f9dbcd2a66f9e528))

## [1.2.5](https://github.com/AlexSwensen/sheafly/compare/v1.2.4...v1.2.5) (2026-11-05)

### Bug Fixes

* fix the 3 dot menu besides each item so it renders correctly ([a1b6bc9](https://github.com/AlexSwensen/sheafly/commit/a1b6bc99c020c2dcc22b3726a17d7c69a57f6902))

## [1.2.4](https://github.com/AlexSwensen/sheafly/compare/v1.2.3...v1.2.4) (2026-11-05)

### Bug Fixes

* **db:** refactor db into its own package ([a72b647](https://github.com/AlexSwensen/sheafly/commit/a72b6472d86d10bf2798bf4e0abb156e4d8ac9a2))

## [1.2.3](https://github.com/AlexSwensen/sheafly/compare/v1.2.2...v1.2.3) (2026-11-04)

### Bug Fixes

* **node:** update workflows for node 26 ([f5af408](https://github.com/AlexSwensen/sheafly/commit/f5af408b72e50445d11677b432afca3dd293a527))
* **node:** upgrade node and prep for better auth ([cb9dee3](https://github.com/AlexSwensen/sheafly/commit/cb9dee366f12eec7a88700a293fb03a5f8d84714))

## [1.2.2](https://github.com/AlexSwensen/sheafly/compare/v1.2.1...v1.2.2) (2026-11-03)

### Bug Fixes

* each command element is now its own file ([4f622a0](https://github.com/AlexSwensen/sheafly/commit/4f622a0da79f795ae3b3ee79d84f7d6be1bcd384))

## [1.2.1](https://github.com/AlexSwensen/sheafly/compare/v1.2.0...v1.2.1) (2026-11-02)

### Bug Fixes

* offer to reset local data when IndexedDB fails to open ([a6631dd](https://github.com/AlexSwensen/sheafly/commit/a6631dd4ab238987679f8ffdd51bac2e0e47703b))

## [1.2.0](https://github.com/AlexSwensen/sheafly/compare/v1.1.0...v1.2.0) (2026-11-02)

### Features

* **client:** link to the contributing guide and issue tracker from the sidebar ([1b4d7c5](https://github.com/AlexSwensen/sheafly/commit/1b4d7c5de4e919bac7b7ad0e53ccca30810f369e))

## [1.1.0](https://github.com/AlexSwensen/sheafly/compare/v1.0.1...v1.1.0) (2026-11-02)

### Features

* **client:** warn when not served over HTTPS ([d20cfb5](https://github.com/AlexSwensen/sheafly/commit/d20cfb5068991ad4a2d68ce7485632be65b47e5b))

### Bug Fixes

* **client:** generate IDs without crypto.randomUUID over plain HTTP ([30f778a](https://github.com/AlexSwensen/sheafly/commit/30f778a69c30ce5d019de2c47de61534942d52dc))

## [1.0.1](https://github.com/AlexSwensen/sheafly/compare/v1.0.0...v1.0.1) (2026-11-02)

### Bug Fixes

* **docker:** use PORT in the container health check ([3db6f0e](https://github.com/AlexSwensen/sheafly/commit/3db6f0ef01fc368fee011329efccc62572914343))

## 1.0.0 (2026-11-02)

### Features

* initial release of sheafly ([19a2268](https://github.com/AlexSwensen/notes-app/commit/19a22685b3e14fb91fd9e1fd01d9977958540081))
