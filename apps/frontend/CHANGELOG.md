# Changelog

## [1.96.0](https://github.com/hackclub/orchard/compare/frontend/v1.95.0...frontend/v1.96.0) (2026-12-17)


### Features

* **server:** lock cloudflare domains automatically ([cf16bf2](https://github.com/hackclub/orchard/commit/cf16bf2e30221297d6e32ad2f8dd5cc6d9af78af))

## [1.95.0](https://github.com/hackclub/orchard/compare/frontend/v1.94.1...frontend/v1.95.0) (2026-12-17)


### Features

* **frontend:** clusters admin ([0e0ffe2](https://github.com/hackclub/orchard/commit/0e0ffe2f2fa35c635ca41decc615943abb62fb30))
* **frontend:** runtime class and deployment domain per cluster ([6cfc16d](https://github.com/hackclub/orchard/commit/6cfc16dd16a3afaf6140f38ec4cb97bce510e9ef))


### Bug Fixes

* **frontend:** cluster settings render with empty list errors ([d763613](https://github.com/hackclub/orchard/commit/d763613d12e56ac81ca94dd5e2380a91f77d0271))
* **frontend:** full width port settings ([96ce85f](https://github.com/hackclub/orchard/commit/96ce85f18e05a72ab232d2a768a27615eb21ea62))
* **server:** one registry project per cluster ([b7298d2](https://github.com/hackclub/orchard/commit/b7298d2cb4aa040d27da7dc014b9fa1bd27b4b0c))

## [1.94.1](https://github.com/hackclub/orchard/compare/frontend/v1.94.0...frontend/v1.94.1) (2026-12-17)


### Bug Fixes

* **server:** clearer copy when the other provider is in use ([db483cf](https://github.com/hackclub/orchard/commit/db483cf4a7f1620f9b5203eb4e8069fffea7d17a))

## [1.94.0](https://github.com/hackclub/orchard/compare/frontend/v1.93.1...frontend/v1.94.0) (2026-12-17)


### Features

* **frontend:** vercel settings in admin networking ([6f5d7fc](https://github.com/hackclub/orchard/commit/6f5d7fc57b436cf055e1719a2f024c2749c0c884))


### Bug Fixes

* **frontend:** drop the cloudflare limits note ([7a97fad](https://github.com/hackclub/orchard/commit/7a97fad183e0a974835f3038cf2ff68f92e8bc80))

## [1.93.1](https://github.com/hackclub/orchard/compare/frontend/v1.93.0...frontend/v1.93.1) (2026-12-17)


### Bug Fixes

* bump vite and semver past audit advisories ([458e2e4](https://github.com/hackclub/orchard/commit/458e2e41ef0a949026fcb54ddfece2227101a783))
* **frontend:** check unchecked edge domains on load ([8ec6c6b](https://github.com/hackclub/orchard/commit/8ec6c6bf5b50698995e25e50e7fed977c33d25b6))

## [1.93.0](https://github.com/hackclub/orchard/compare/frontend/v1.92.0...frontend/v1.93.0) (2026-12-17)


### Features

* **frontend:** edge controls in the network tab ([95fa942](https://github.com/hackclub/orchard/commit/95fa9426a7e2412b98478553f0906b7daacc0f40))


### Bug Fixes

* **frontend:** align edge mock and tests with policy ([98b34b4](https://github.com/hackclub/orchard/commit/98b34b4eed999e9c3722fad7e46399ed20d7a798))
* **frontend:** restore the setup logo font and close the wave seam ([c51d6d4](https://github.com/hackclub/orchard/commit/c51d6d4611421eb5985ce65c3100013cb790920b))
* **frontend:** trace squircle corners on card overlays ([d8c097b](https://github.com/hackclub/orchard/commit/d8c097b2be6dbb304f011dca58d502f7159edf5d))

## [1.92.0](https://github.com/hackclub/orchard/compare/frontend/v1.91.0...frontend/v1.92.0) (2026-12-11)


### Features

* **frontend:** release a kept port number ([826da90](https://github.com/hackclub/orchard/commit/826da908bb6ae35cc5bffebebf96a5aa2d956291))
* **frontend:** show x-access-token as the bypass header ([e75e0a1](https://github.com/hackclub/orchard/commit/e75e0a1bb6b02ec89a9acfb7587bf7db1f97f75a))


### Bug Fixes

* **frontend:** let type utilities reach menus and dropdowns ([eca6302](https://github.com/hackclub/orchard/commit/eca63025d6cf7fbd33f4d78603b1878de16685c0))
* **server:** page logs without skipping lines ([db8fbb8](https://github.com/hackclub/orchard/commit/db8fbb817b2e706cd5c9eca5163dfa95b12614e3))

## [1.91.0](https://github.com/hackclub/orchard/compare/frontend/v1.90.0...frontend/v1.91.0) (2026-12-09)


### Features

* **frontend:** keep client addresses on a public port ([02f83ea](https://github.com/hackclub/orchard/commit/02f83ea4235008f04c82e118d77aabeecee7bf10))
* **server:** plain text email option and dark theme html email ([#62](https://github.com/hackclub/orchard/issues/62)) ([b7f25fe](https://github.com/hackclub/orchard/commit/b7f25fe7efb1bdb64946f8ce35876faea1fbe028))


### Bug Fixes

* **deps:** roll up minimatch, ws, tar, dompurify and terser security updates ([#64](https://github.com/hackclub/orchard/issues/64)) ([5c406ae](https://github.com/hackclub/orchard/commit/5c406ae2505fe3c527c3ff847d0659ebf86ef8db))
* **frontend:** hide client addresses when not allowed ([b62207f](https://github.com/hackclub/orchard/commit/b62207f9768077625c0c6e01ee34ea187c4ed348))
* **frontend:** keep pins in sync across tabs ([12cd9d3](https://github.com/hackclub/orchard/commit/12cd9d3218aa36faedf65950961905eb8c5a6ddb))
* **frontend:** only strip leading log timestamps ([fbe0af0](https://github.com/hackclub/orchard/commit/fbe0af0c8b5aa0b1a89af3f6643c797389831758))
* **frontend:** preload allo and let type utilities win ([fa81b5b](https://github.com/hackclub/orchard/commit/fa81b5b105bc0660fb28d97fec82176d9eca837a))
* **frontend:** prevent phantom pinned deployments ([#49](https://github.com/hackclub/orchard/issues/49)) ([564aa68](https://github.com/hackclub/orchard/commit/564aa686cfcc90ee74a935b32ac13f08f018f1f4))
* **frontend:** show paused image updates and digests ([b127334](https://github.com/hackclub/orchard/commit/b1273349ecc837d63f5c5ea7a2203ba4ac54fe78))
* **frontend:** status page backoff and fast builder default ([4519c25](https://github.com/hackclub/orchard/commit/4519c259c5b7adfc3dbdee89523138e58144dfd8))
* **server:** scope public port numbers to their ip ([e67be59](https://github.com/hackclub/orchard/commit/e67be593aeff747484548c979b8d25cd493d1abe))
* upgrade node to 24 ([#65](https://github.com/hackclub/orchard/issues/65)) ([171f598](https://github.com/hackclub/orchard/commit/171f59890ed35c1746d8ecb3e083b869f2c9038d))

## [1.90.0](https://github.com/hackclub/orchard/compare/frontend/v1.89.0...frontend/v1.90.0) (2026-11-30)


### Features

* **frontend:** choose fast builder routing in admin ([d06e901](https://github.com/hackclub/orchard/commit/d06e901ffa322e777816c6fb2e01352d56833ed7))
* **frontend:** public port settings and picker ([f2b6cf8](https://github.com/hackclub/orchard/commit/f2b6cf8d368c3e8c3afa7fd2ab8b2b0f88879d49))
* **frontend:** set the app in allo ([276c3dc](https://github.com/hackclub/orchard/commit/276c3dc1b64ef0daadcc5a2ffa357afd308f8414))
* **server:** attach gpus and host devices to apps ([#35](https://github.com/hackclub/orchard/issues/35)) ([acf186d](https://github.com/hackclub/orchard/commit/acf186d8de5312146dc0d359f7c6f66173f76e22))
* **server:** follow image tags and auto-update apps ([a865b87](https://github.com/hackclub/orchard/commit/a865b87370d0ca698c9365bc2ee247da130bd974))
* **server:** let tailscale join a self-hosted control server ([#19](https://github.com/hackclub/orchard/issues/19)) ([a1c7894](https://github.com/hackclub/orchard/commit/a1c7894b2ee75cc1aa626171d19ca6b1d3feb7ad))


### Bug Fixes

* **frontend:** label the member access toggle ([#34](https://github.com/hackclub/orchard/issues/34)) ([54f1c7b](https://github.com/hackclub/orchard/commit/54f1c7bf4f764137a23a89e56b02e8c3a31dc7ae))
* **frontend:** show uploaded app icons in lists ([321ce5b](https://github.com/hackclub/orchard/commit/321ce5b6e3e78827d1b4bdc560d33f1953b4c800))
* **server:** allow upgrading guests to org members ([#30](https://github.com/hackclub/orchard/issues/30)) ([c87ab9a](https://github.com/hackclub/orchard/commit/c87ab9a77a4ffd475cf428acd6eb8f624d1b3ffe))
* **server:** hold failed image pulls until tag moves ([6b6ed65](https://github.com/hackclub/orchard/commit/6b6ed65981ac4e3d3dd281e393cdc2eb332f4745))
* **server:** record image pulls before restarting ([8933fb3](https://github.com/hackclub/orchard/commit/8933fb3fbd00e6d39b595c16280a35c0df3427db))
* **server:** stop status page crowds draining the db ([#37](https://github.com/hackclub/orchard/issues/37)) ([7db5a86](https://github.com/hackclub/orchard/commit/7db5a86500e6cee2bc519ceffb499f578c421e0d))

## [1.89.0](https://github.com/hackclub/orchard/compare/frontend/v1.88.0...frontend/v1.89.0) (2026-11-23)


### Features

* **frontend:** full file explorer in the files tab ([09d7942](https://github.com/hackclub/orchard/commit/09d7942ee03973228887d0728d0a1d91a07b22d1))
* list and download files in a pod ([#8](https://github.com/hackclub/orchard/issues/8)) ([9707d06](https://github.com/hackclub/orchard/commit/9707d0687f848d97797335d2196781f142749749))


### Bug Fixes

* **frontend:** align the files tab to the guides ([82e8548](https://github.com/hackclub/orchard/commit/82e8548c410b8aa6f85e8e37201446ff417c44b0))
* **frontend:** open symlinked folders in the files tab ([4361a9b](https://github.com/hackclub/orchard/commit/4361a9b86b36488b63e3fb0e789d16186978d2a3))
* **frontend:** redeem the orchardctl login link when its code arrives ([#15](https://github.com/hackclub/orchard/issues/15)) ([1152ca3](https://github.com/hackclub/orchard/commit/1152ca348b536271bd87c1a9d2549d0dab20f223))

## [1.88.0](https://github.com/hackclub/orchard/compare/frontend/v1.87.0...frontend/v1.88.0) (2026-11-17)


### Features

* **frontend:** add app pictures ([91dc44e](https://github.com/hackclub/orchard/commit/91dc44e0538064111ed650cd4be44e92080cc131))
* **frontend:** revamp template discovery ([8365d93](https://github.com/hackclub/orchard/commit/8365d933c7ad4e8a71324d2e171936b6b9630019))


### Bug Fixes

* **server:** refuse yaml alias bombs in compose and score ([f7828b6](https://github.com/hackclub/orchard/commit/f7828b6f3ae69ffba03b76ed76d5d96c4ddd4573))
* **server:** require a fresh sign-in to weaken sign-in ([9d085c7](https://github.com/hackclub/orchard/commit/9d085c7fd82a642913c9c50d223bb36bbcbb8d2d))

## [1.87.0](https://github.com/hackclub/orchard/compare/frontend/v1.86.1...frontend/v1.87.0) (2026-11-10)


### Features

* **frontend:** admin limits page ([9418592](https://github.com/hackclub/orchard/commit/9418592f46de2e76abdc6f54af9e03220df94296))

## [1.86.1](https://github.com/hackclub/orchard/compare/frontend/v1.86.0...frontend/v1.86.1) (2026-11-10)


### Bug Fixes

* **frontend:** drop stale Valkey hint ([160b69f](https://github.com/hackclub/orchard/commit/160b69fdcd890ed2c8679f8da1974dde3f103091))

## [1.86.0](https://github.com/hackclub/orchard/compare/frontend/v1.85.1...frontend/v1.86.0) (2026-11-09)


### Features

* **frontend:** add source link to account menu ([5eb4acd](https://github.com/hackclub/orchard/commit/5eb4acd128555c0ae02fbe18c44d3a7ddf7bb74e))


### Bug Fixes

* **frontend:** simplify the telemetry statement ([e897fe3](https://github.com/hackclub/orchard/commit/e897fe3d5a661a1cb771f3ff65397bb3ad32a6c3))

## [1.85.1](https://github.com/hackclub/orchard/compare/frontend/v1.85.0...frontend/v1.85.1) (2026-11-09)


### Bug Fixes

* **frontend:** render release notes as plain markdown ([a39ed25](https://github.com/hackclub/orchard/commit/a39ed2572c71e5bd455ee8027cf1449e00f6fe02))

## [1.85.0](https://github.com/hackclub/orchard/compare/frontend/v1.84.0...frontend/v1.85.0) (2026-11-09)


### Features

* **frontend:** pilot skullet measured skeletons ([a65a915](https://github.com/hackclub/orchard/commit/a65a9154d6cdd0dac30043d6b5df3b2b9e8b6336))


### Bug Fixes

* **frontend:** finish skullet pilot states ([5a75e4e](https://github.com/hackclub/orchard/commit/5a75e4e40cdb8f0798f50743ed1229baf0aaa653))

## [1.84.0](https://github.com/hackclub/orchard/compare/frontend/v1.83.0...frontend/v1.84.0) (2026-11-09)


### Features

* **frontend:** hide unused work orgs, instance scim and unlink ([fa7a5d4](https://github.com/hackclub/orchard/commit/fa7a5d4613963e508b29d9b0827dfbe6c267b5f8))
* **frontend:** linked work orgs and sso identity hints ([167eecb](https://github.com/hackclub/orchard/commit/167eecb46207095f69e299a02ff32b4a80e9ebcc))
* **frontend:** org-limited tokens from sso sessions ([f82f2f2](https://github.com/hackclub/orchard/commit/f82f2f2275ad23995df23039911839665688a25d))
* **frontend:** passkey-only sign-in and domain owner notice ([6a06da3](https://github.com/hackclub/orchard/commit/6a06da3d8c28158a959baf8fe884a5f6834bf50d))
* **frontend:** trust-email toggle for instance saml ([8993e89](https://github.com/hackclub/orchard/commit/8993e898d423176fe55e1e5237c250bb1ee7ae2e))
* **frontend:** turn access off and on, project access rules ([bb7c2fe](https://github.com/hackclub/orchard/commit/bb7c2fe39560b2f6893661cd347e7ed977d61946))


### Bug Fixes

* **frontend:** type the mock instance scim tokens ([928ec3e](https://github.com/hackclub/orchard/commit/928ec3ef6b346ee94406063959b211fe73f66436))

## [1.83.0](https://github.com/hackclub/orchard/compare/frontend/v1.82.0...frontend/v1.83.0) (2026-11-08)


### Features

* **frontend:** admin controls for new organization limits ([fa6ea98](https://github.com/hackclub/orchard/commit/fa6ea9885a3d7fc670f0d994b018fe2869d125c9))
* **frontend:** group rules, organization creation and superadmin group in SSO settings ([b574ffc](https://github.com/hackclub/orchard/commit/b574ffc02f91ac86c6baf17b82b4be29fdca03ff))

## [1.82.0](https://github.com/hackclub/orchard/compare/frontend/v1.81.0...frontend/v1.82.0) (2026-11-05)


### Features

* **frontend:** warn about third-party grafts ([66d8324](https://github.com/hackclub/orchard/commit/66d83245c827cf27fd5c979d67d391ef2d578bbc))

## [1.81.0](https://github.com/hackclub/orchard/compare/frontend/v1.80.0...frontend/v1.81.0) (2026-11-05)


### Features

* **frontend:** add custom domain proof setting ([dc1ba0f](https://github.com/hackclub/orchard/commit/dc1ba0fcb13ba64acfdb30cc0a4c569ece23d867))
* **frontend:** warn about open paths on a domain ([74645a7](https://github.com/hackclub/orchard/commit/74645a717c0f44466748c545ce2324f140c2ee3f))


### Bug Fixes

* **frontend:** show dns records for domain proof ([be82c03](https://github.com/hackclub/orchard/commit/be82c036f25a3aaeeb7f0a301b3c8db18f0e1e96))

## [1.80.0](https://github.com/hackclub/orchard/compare/frontend/v1.79.0...frontend/v1.80.0) (2026-11-05)


### Features

* **frontend:** show which org a token works in ([0bb307c](https://github.com/hackclub/orchard/commit/0bb307cf610348653d872291e6f4570f5b2b1d4e))


### Bug Fixes

* **frontend:** catch timed out view transitions ([0d5e08d](https://github.com/hackclub/orchard/commit/0d5e08ddd43e7bc69c03efec50cd19938aecd9a5))
* **frontend:** keep secrets out of session replay ([693f6b3](https://github.com/hackclub/orchard/commit/693f6b3e49643b260b47c0909eeb67f9627d92c7))
* **frontend:** offer every sign-in on protected apps ([f8ca4a0](https://github.com/hackclub/orchard/commit/f8ca4a00768e69969e1f5a364675b5d094bed7e8))
* **frontend:** serve only raster images from proxy ([70cef13](https://github.com/hackclub/orchard/commit/70cef1349b1449ed3560b2bc7a7c3923580c107e))
* **server:** limit protection return urls ([97f90ce](https://github.com/hackclub/orchard/commit/97f90ce43baf7af1ae61713ee4981cfeb8e9ff45))

## [1.79.0](https://github.com/hackclub/orchard/compare/frontend/v1.78.0...frontend/v1.79.0) (2026-11-02)


### Features

* **frontend:** public database address in connect ([c077332](https://github.com/hackclub/orchard/commit/c0773321f164f27fa0d7a95219169aef1addcb8e))


### Bug Fixes

* **frontend:** keep database health during refreshes ([f9b9a19](https://github.com/hackclub/orchard/commit/f9b9a193be1ad48dcbf2bf770d8463223287e30b))

## [1.78.0](https://github.com/hackclub/orchard/compare/frontend/v1.77.0...frontend/v1.78.0) (2026-11-01)


### Features

* **frontend:** restyle template instance page ([9198416](https://github.com/hackclub/orchard/commit/9198416c385770ac359d71ae28cadae12205b3ad))
* **frontend:** search github repos as you type ([ab9734d](https://github.com/hackclub/orchard/commit/ab9734d9147b157ac7f476e3ed4931d3fbceec26))
* mark template resources on project page ([6b31668](https://github.com/hackclub/orchard/commit/6b316686cbf17fdfcfd86ca50c6f8e8995700905))


### Bug Fixes

* **frontend:** github banner waits for the status check ([0e719c9](https://github.com/hackclub/orchard/commit/0e719c9531af58ce3e466bcfecc68f1ef16b73c3))

## [1.77.0](https://github.com/hackclub/orchard/compare/frontend/v1.76.1...frontend/v1.77.0) (2026-11-01)


### Features

* copy databases across projects ([6f9edcf](https://github.com/hackclub/orchard/commit/6f9edcfac63c275c045335f1a97eee266b9185bb))
* **frontend:** add an Amp tab to the MCP settings ([#198](https://github.com/hackclub/orchard/issues/198)) ([2bcd2e6](https://github.com/hackclub/orchard/commit/2bcd2e67d5ca4755286e62543ab4593fbfb5a008))
* **frontend:** edit project description ([28a5346](https://github.com/hackclub/orchard/commit/28a534631dfcf61e99cb46dc11f08dc5cd11feb5))
* **frontend:** group build logs by docker stage ([a8c79c9](https://github.com/hackclub/orchard/commit/a8c79c93dd952b2d1903ce5f0a895204281da33d))
* **frontend:** slow loads show a loading bar with real progress instead of skeletons, and the error rate card says when it didn't load ([eab21b1](https://github.com/hackclub/orchard/commit/eab21b1c50364f1a7a25507224dd27af6b186ad8))
* link findings to their release ([ba87fe8](https://github.com/hackclub/orchard/commit/ba87fe89aef47d2fc37b89dc0bf11cb034d4c382))


### Bug Fixes

* **frontend:** fewer app page refetches ([990ace1](https://github.com/hackclub/orchard/commit/990ace15cebdb319860d031a62f3fbcd83c611c8))
* **frontend:** instant new menu navigation ([2638dfe](https://github.com/hackclub/orchard/commit/2638dfe76f0d4ab363177b08031984a0afc02249))
* **frontend:** no banding under page fades ([25e2896](https://github.com/hackclub/orchard/commit/25e2896733cceb1a229b416d24f2505733a75a94))
* **frontend:** no layout shift on loading cards ([0ff8629](https://github.com/hackclub/orchard/commit/0ff86293cad027c833a89d4757830d51b4108fc2))
* **frontend:** parallel loads on new app and usage ([f4c0303](https://github.com/hackclub/orchard/commit/f4c03038c85e6431c748c77c531b3df7588b03a9))
* **frontend:** pinned theme colours paint exactly ([78b0cbf](https://github.com/hackclub/orchard/commit/78b0cbf06ca80c7a08fc05f90d9b9a1023bfb2b9))
* **frontend:** poll org overview less ([ce3d0e0](https://github.com/hackclub/orchard/commit/ce3d0e066e1930e98be28f551a36f2987bec929e))
* **frontend:** reduce transparency works in dark mode ([33e8eb5](https://github.com/hackclub/orchard/commit/33e8eb525077b0e410df13be72c470937d25ddcc))
* **frontend:** skip org lookup on project pages ([37ca3ce](https://github.com/hackclub/orchard/commit/37ca3ce14aacf6172351e40fa5c900c4cbce6bca))
* **frontend:** squircle avatars, consistent plan label ([cabf0e5](https://github.com/hackclub/orchard/commit/cabf0e5b6ec9c92eb583ccfbe2b0f4ab7eac8d9f))
* **frontend:** themed app page skeleton ([257bf74](https://github.com/hackclub/orchard/commit/257bf74f9715510f00d291aebe3715d12653c499))
* **frontend:** themed toasts ([9f5029a](https://github.com/hackclub/orchard/commit/9f5029aa8bcdbaa983783a8a9cb0ce46f8b18e69))
* **frontend:** themed, centered boot splash ([53f3b09](https://github.com/hackclub/orchard/commit/53f3b09e6454252f858ed08aed8d9cc5ed28479d))
* **frontend:** tidy header-only cards ([7314f4c](https://github.com/hackclub/orchard/commit/7314f4c076efd9bd85d11c0cb713decefa82554f))
* **frontend:** toast insets come from the same constants as its width, and the design system records toast, action and key rules ([3647038](https://github.com/hackclub/orchard/commit/36470382b165f9814b3601cdc22ac949f3d74f84))
* show org default resource values ([34ce941](https://github.com/hackclub/orchard/commit/34ce941379117840a8f9cd4ab25720758bd5409d))

## [1.76.1](https://github.com/hackclub/orchard/compare/frontend/v1.76.0...frontend/v1.76.1) (2026-11-01)


### Bug Fixes

* **frontend:** grouped lists and the alert stack never render the same key twice, which crashed the page ([db1f029](https://github.com/hackclub/orchard/commit/db1f0296aa771d59edf3418abb810b9b3ea8be76))
* **frontend:** logs on a crash opens the output from before the kill, and on other problems opens the console on that pod ([e017e5b](https://github.com/hackclub/orchard/commit/e017e5bc7824712cd6dbeb8e9b9b5757dc6adf42))
* **frontend:** single toasts keep a real right inset and the update toast says orchard was updated ([0486ae5](https://github.com/hackclub/orchard/commit/0486ae512d5313017f7e049143c43d59d817e48b))

## [1.76.0](https://github.com/hackclub/orchard/compare/frontend/v1.75.0...frontend/v1.76.0) (2026-11-01)


### Features

* request data, attack signals, image scanning and database protection only show what an instance can actually do ([66891ce](https://github.com/hackclub/orchard/commit/66891cedb987beabeac86608d984f02d8c8982c4))


### Bug Fixes

* **frontend:** names, hosts, emails and paths truncate or wrap everywhere instead of stretching their containers ([1fc9e18](https://github.com/hackclub/orchard/commit/1fc9e1850e72fbe60847fa77e12d5c1b732fce93))

## [1.75.0](https://github.com/hackclub/orchard/compare/frontend/v1.74.0...frontend/v1.75.0) (2026-11-01)


### Features

* **frontend:** activity history groups by day, titles every build by its commit and folds runs of failed builds ([5e78b23](https://github.com/hackclub/orchard/commit/5e78b2383c0e2065c11faaf944f7978358b42951))
* **frontend:** the extra domains count opens a menu of every domain ([874c3e2](https://github.com/hackclub/orchard/commit/874c3e25f53b33ea9918d470ca78045c56f6b26a))
* **frontend:** the mcp tab builds the server url from the toolsets and access you pick ([efeb44a](https://github.com/hackclub/orchard/commit/efeb44ac9963424f226ed2dc3382b7752aadb02b))
* **frontend:** the new menu deploys straight from a github repo, and every field on the new app form stacks its label ([c6bb0fd](https://github.com/hackclub/orchard/commit/c6bb0fdc227eb1288bb7ec523e7b5738005e2a3e))
* **mcp:** every toolset and the exec scope by default, and a scope on the server url can only lower what a connection gets ([a02309f](https://github.com/hackclub/orchard/commit/a02309f0b47988433ea74b8f266f0a0f53f5576c))
* projects order by their latest real activity, from audit events, deploys and builds ([7b73e77](https://github.com/hackclub/orchard/commit/7b73e771337becf9e2c0f73ab2c63729445c2482))
* requests filter by path, status, method, duration and client, and a request opens with its details and the app's logs around it ([9d95a56](https://github.com/hackclub/orchard/commit/9d95a561ed82c674dca3985af926dca747bbe5e3))


### Bug Fixes

* attack signals fold cluster and private addresses into one hidden source and never call them a flood ([0ebf836](https://github.com/hackclub/orchard/commit/0ebf836882ddd3191d8bc9cc99721137adc45953))
* **frontend:** dark mode keeps the active nav icon readable and drops the glass rim's shimmer ([d37e086](https://github.com/hackclub/orchard/commit/d37e086a18c4f7165ebefb6da1e712725018f196))
* **frontend:** dark themes get quieter borders and a dark active nav pill for working at night ([3e9d107](https://github.com/hackclub/orchard/commit/3e9d10771462d61984d7f8725cc8115b7afd4c0d))
* **frontend:** error spikes and rollbacks join the app page's alert stack as dismissible cards instead of a banner of their own ([8ca8ea9](https://github.com/hackclub/orchard/commit/8ca8ea9c8f18f1eca5395ffba723c538991d2a66))
* **frontend:** menu counts sit at the row's edge, and the avatar badge counts the same checks as instance admin ([49901b6](https://github.com/hackclub/orchard/commit/49901b66d202486d38a9a016487590f284b4c451))
* **frontend:** menus match their trigger or cap at 20rem, so long names truncate instead of stretching them ([6ebb993](https://github.com/hackclub/orchard/commit/6ebb9931ac65c9db7643b434b2d355a37e738621))
* **frontend:** meta lists truncate long values like image references ([9311041](https://github.com/hackclub/orchard/commit/93110413453824c495503b15905da2bd21b58651))
* **frontend:** modals fade in and out on the settle curve instead of rising ([e9e2250](https://github.com/hackclub/orchard/commit/e9e225005648eca93639e8dae2c7f7a7a4875ae5))
* **frontend:** needs attention leaves room under its title ([9f5c6b0](https://github.com/hackclub/orchard/commit/9f5c6b0ce0cb0c6e8a63370b9b0a032d7fa582d0))
* **frontend:** observe gives its controls room above the tabs, findings can be dismissed, a healthy zero error rate is a reading and runtime and uptime sit on their sections ([79565fc](https://github.com/hackclub/orchard/commit/79565fc5982e60277954eca2290f27b37b7264ac))
* **frontend:** project gradients bake small, only near the viewport, and come back instantly from cache ([d5e5624](https://github.com/hackclub/orchard/commit/d5e5624536e4d6a1ee32955f38a68b0b69665ef9))
* **frontend:** recent builds cover every project the page shows, not only ones you're a member of ([4bfda19](https://github.com/hackclub/orchard/commit/4bfda1911ff4f7023c22a005bdfe1b9eb3345de1))
* **frontend:** section card controls, resource lists and disclosure groups keep their spacing under the title ([5e1de14](https://github.com/hackclub/orchard/commit/5e1de1466359f4d1c1c1b8fc9f18b73979e2e1cb))
* **frontend:** solid tiles use the solid status fills with a white glyph, so dark mode stops showing pastel blocks ([16305d9](https://github.com/hackclub/orchard/commit/16305d9fd826b13355d3d8ea7bd21178d1701530))
* **frontend:** the featured build's commit line truncates instead of running past the card ([35e9f24](https://github.com/hackclub/orchard/commit/35e9f244eae165505b8e8b9297bb90b7259214ab))
* **frontend:** widget header controls keep a full gap above the content ([ecc836f](https://github.com/hackclub/orchard/commit/ecc836fa388ee100834a3475bed984d861abbd40))

## [1.74.0](https://github.com/hackclub/orchard/compare/frontend/v1.73.0...frontend/v1.74.0) (2026-11-01)


### Features

* computeHealth moves to packages/health so the app page and the server agree on what is wrong ([a017f10](https://github.com/hackclub/orchard/commit/a017f1060b3d1362dd481f738c4f281eb1187c00))
* **frontend:** adding a domain is one address field that picks the port, maps shared paths and walks you through dns ([8d48457](https://github.com/hackclub/orchard/commit/8d48457fac8a85337123a7cece70b67b855329e2))
* **frontend:** builds open on the failing step with its cause and fix, in vercel-style phase sections that keep following the log ([3a75cc9](https://github.com/hackclub/orchard/commit/3a75cc994f266c97b6a35b7bfabac83963576897))
* **frontend:** database page redesign with a console overview, connect sheet, health checklist, backups as restore points and the overhaul ui ([487f69c](https://github.com/hackclub/orchard/commit/487f69c4c6c045e1b6a0b63a66def59fc56d484d))
* **frontend:** kit gets one card corner per page, capsule shapes, session tabs, item labels, avatar edit, swatch picker, check list and a resource header ([6f9dd74](https://github.com/hackclub/orchard/commit/6f9dd74a79983b8a8f046561957717a043e6a9bd))
* **frontend:** log search, level and pod join the observe permalink ([28b5339](https://github.com/hackclub/orchard/commit/28b53394d499ff3480922c047301a632193c9cf7))
* **frontend:** logs filter in one capsule, errors as ticks on the edge, and selected lines float a copy and download bar ([5aa19c3](https://github.com/hackclub/orchard/commit/5aa19c367215cb95bdc83ab345a70794cd14c2d9))
* **frontend:** network is a domains card and a ports card, dns setup shows the exact records, protection is plainly named and every sheet opens the same way ([a8df78d](https://github.com/hackclub/orchard/commit/a8df78d712f3c60f8b65820e23d69d3980602a0f))
* **frontend:** network is a ledger of addresses per port with who can reach each one, and sheets are rounder, centred and walk you through making a port public ([71610ec](https://github.com/hackclub/orchard/commit/71610ecbcec11cad97a2a2df7207476b383b0edf))
* **frontend:** network is one ports card where each port's domains, public port and tailnet branch off it, with a single add menu ([2f442fa](https://github.com/hackclub/orchard/commit/2f442faf8e7049f213c2dcc237fcebc9f00e020f))
* **frontend:** network tab stacks domains, public ports and the tailnet on top of each private port ([d9152d0](https://github.com/hackclub/orchard/commit/d9152d06a8ac67b1f108747f70dc6905e3df01ac))
* **frontend:** observe gets underline view tabs, one tidy control tray, charts that share a gutter and list cards sized to their rows ([da9d15d](https://github.com/hackclub/orchard/commit/da9d15daf34e0e6b6ca040fb308866d59257cfdf))
* **frontend:** observe lives in the url so a link opens the same range, crosshair and panel ([c87c24a](https://github.com/hackclub/orchard/commit/c87c24a3d423135a6347db0adb1f344d5942e41b))
* **frontend:** org and account settings share one shell, header and kit-only cards ([0cdaadd](https://github.com/hackclub/orchard/commit/0cdaadda50adf1ef372490dbe5a538719e00837c))
* **frontend:** ports are sections with their ways in underneath, add security sits on every domain, redirect is a visible switch and the sheets lose their filler copy ([3da25fa](https://github.com/hackclub/orchard/commit/3da25fa61372b3921a7c3987c700c5ea42dcce15))
* **frontend:** the overview shows what the app depends on and the worst thing about each ([05f135f](https://github.com/hackclub/orchard/commit/05f135fbb184539e97523071150f12ce3331eebc))
* **frontend:** the security tab shows attack attempts, who sent them, and rate-limits the app after a confirm ([a9fcbe3](https://github.com/hackclub/orchard/commit/a9fcbe38a272f64efb70620cd4219896a0b09f83))
* **frontend:** usage page redesign on kit tiles, top lists and tables, hidden from guests ([b526ab4](https://github.com/hackclub/orchard/commit/b526ab4c5fb2733baaf0df672987ee9e918585ab))
* image scanning picks harbor or the bundled trivy scanner, off until a superadmin turns it on ([6a6ed12](https://github.com/hackclub/orchard/commit/6a6ed124464e04a2c5cccda2b15b43e10347de3e))
* release notes get their own ui release track and load at runtime, so a note never bumps the frontend ([4ef98ee](https://github.com/hackclub/orchard/commit/4ef98ee9843cf87bca7c7d158ec9c27e84a71385))
* **server:** database checkpoints, point in time restores and forks that survive restarts, a 30 day trash, restore tests, pooler, ha and users ([aacf656](https://github.com/hackclub/orchard/commit/aacf6566d5cab78aa67e911037ad058f6d67f18b))
* **server:** dns check returns the records to create and accepts a records for root domains ([b20fc93](https://github.com/hackclub/orchard/commit/b20fc93560fbd3dc74cdbdf3415db13678e01831))
* **server:** one diagnosis call composes health, verdicts, findings, changes, resources, requests and security, and mcp agents can use all of it ([4d3cc52](https://github.com/hackclub/orchard/commit/4d3cc5270ee97c331c254696c7658d3203854c61))


### Bug Fixes

* **frontend:** row actions keep their whole hover fill instead of being cut at the card edge ([49bbcd8](https://github.com/hackclub/orchard/commit/49bbcd824f57d20ba25b816278a483d7369cc76f))
* **frontend:** truncated labels keep their descenders, top lists hug their numbers, widget titles line up and top sources read as a list ([348e3ba](https://github.com/hackclub/orchard/commit/348e3ba7ec614a58308cf75615a4d3c11ea59f79))
* **frontend:** typecheck passes again, with module types moved into ts files and a local placement type ([9f7927b](https://github.com/hackclub/orchard/commit/9f7927b9104958b9e2279b99059ef76b33eccd3f))

## [1.73.0](https://github.com/hackclub/orchard/compare/frontend/v1.72.0...frontend/v1.73.0) (2026-10-27)


### Features

* let project members pick the builder ([0fc40e3](https://github.com/hackclub/orchard/commit/0fc40e31604c3a762be64200f593d2228c3c41fd))

## [1.72.0](https://github.com/hackclub/orchard/compare/frontend/v1.71.2...frontend/v1.72.0) (2026-10-26)


### Features

* share organization registry credentials across projects ([#162](https://github.com/hackclub/orchard/issues/162)) ([ec5a3c2](https://github.com/hackclub/orchard/commit/ec5a3c2340e8ab71aa95d1e6623291174d4b98db))

## [1.71.2](https://github.com/hackclub/orchard/compare/frontend/v1.71.1...frontend/v1.71.2) (2026-10-23)


### Bug Fixes

* **frontend:** stop the dashboard repainting the whole viewport on every scroll frame ([6e32aaa](https://github.com/hackclub/orchard/commit/6e32aaa3172634c712d5eba830c9602b7f6cc646))

## [1.71.1](https://github.com/hackclub/orchard/compare/frontend/v1.71.0...frontend/v1.71.1) (2026-10-21)


### Bug Fixes

* bump node to 22.23.4 for the october 2026 security releases ([2c2d032](https://github.com/hackclub/orchard/commit/2c2d03211a30db21df00998d332d2fe8c9bf1bac))

## [1.71.0](https://github.com/hackclub/orchard/compare/frontend/v1.70.2...frontend/v1.71.0) (2026-10-20)


### Features

* **frontend:** create deploy and exec api tokens from settings, not just read ([349a76c](https://github.com/hackclub/orchard/commit/349a76c471a465d70219866504b8e5caf6bc8174))

## [1.70.2](https://github.com/hackclub/orchard/compare/frontend/v1.70.1...frontend/v1.70.2) (2026-10-20)


### Bug Fixes

* **frontend:** build modal stuck on app ready when a fast build reports before the rebuild request returns ([a07e719](https://github.com/hackclub/orchard/commit/a07e71933136f1e9d740f043f813e35b22ee4ad1))

## [1.70.1](https://github.com/hackclub/orchard/compare/frontend/v1.70.0...frontend/v1.70.1) (2026-10-20)


### Bug Fixes

* **frontend:** deployment page crashed opening a tab from the url before the deployment state existed ([f4bd3fd](https://github.com/hackclub/orchard/commit/f4bd3fd531886cb27d92fce980b878cbe6684dc8))

## [1.70.0](https://github.com/hackclub/orchard/compare/frontend/v1.69.0...frontend/v1.70.0) (2026-10-20)


### Features

* **server:** route builds to the firecracker builder behind a posthog flag ([7bdf7bc](https://github.com/hackclub/orchard/commit/7bdf7bc1ac59593d1a4e4d505d7ab47f69cb17d0))

## [1.69.0](https://github.com/hackclub/orchard/compare/frontend/v1.68.1...frontend/v1.69.0) (2026-10-17)


### Features

* **frontend:** env tab warns about variables changed outside orchard ([cce44f2](https://github.com/hackclub/orchard/commit/cce44f2bb4114429c2a9b8f8545733e336ebdacb))


### Bug Fixes

* **server:** kubectl edits never delete secrets or mass-remove env and settings ([e065bc8](https://github.com/hackclub/orchard/commit/e065bc8202e30dc7c275746b1077ea0e0d4adb9e))

## [1.68.1](https://github.com/hackclub/orchard/compare/frontend/v1.68.0...frontend/v1.68.1) (2026-10-16)


### Bug Fixes

* **frontend:** popovers close in place and shared graft screens stay mounted ([83a605f](https://github.com/hackclub/orchard/commit/83a605f0acbafdcc92d451e7c7b3d838e23b1a80))

## [1.68.0](https://github.com/hackclub/orchard/compare/frontend/v1.67.1...frontend/v1.68.0) (2026-10-16)


### Features

* databases pick up spec changes made straight in kubernetes ([a40edfe](https://github.com/hackclub/orchard/commit/a40edfe3d933c35c69783916f8d79200f46c939e))


### Bug Fixes

* a paused database says how big to grow it before writes come back ([5f0ef69](https://github.com/hackclub/orchard/commit/5f0ef69b9a06399c8fd65d5686b0977c8394e4b7))

## [1.67.1](https://github.com/hackclub/orchard/compare/frontend/v1.67.0...frontend/v1.67.1) (2026-10-14)


### Bug Fixes

* rollouts drain gracefully and greenhouses reconnect at once instead of going unavailable for a minute ([b275cae](https://github.com/hackclub/orchard/commit/b275cae7f5a3455e26034369e7e20fb187c21537))

## [1.67.0](https://github.com/hackclub/orchard/compare/frontend/v1.66.0...frontend/v1.67.0) (2026-10-14)


### Features

* greenhouse sessions open instantly from a warm pool and chats run claude code, opencode, fx or codex over acp ([dad8ae6](https://github.com/hackclub/orchard/commit/dad8ae6959e50772c5397c1b4758c23c9a2d6581))

## [1.66.0](https://github.com/hackclub/orchard/compare/frontend/v1.65.0...frontend/v1.66.0) (2026-10-14)


### Features

* the grove moves out of core into the forum graft, grafts get a storage door ([f5a195b](https://github.com/hackclub/orchard/commit/f5a195b1cf1750e82e1f01bedfe4880d6fafa154))

## [1.65.0](https://github.com/hackclub/orchard/compare/frontend/v1.64.0...frontend/v1.65.0) (2026-10-14)


### Features

* community grafts and taps next to official ones, sdk and ui kit publish to npm as [@orchardlabs](https://github.com/orchardlabs) ([fae981d](https://github.com/hackclub/orchard/commit/fae981de67a90b03974129c3408fbaf01e8ff68a))

## [1.64.0](https://github.com/hackclub/orchard/compare/frontend/v1.63.2...frontend/v1.64.0) (2026-10-14)


### Features

* graft database pools are sized per graft and checked against the database limit ([b34981d](https://github.com/hackclub/orchard/commit/b34981d23c7b84ed1aa3572c0aca7a478a5a000e))
* graft sdk, doors, frontend host, author cli and announcements example graft ([88ef3e1](https://github.com/hackclub/orchard/commit/88ef3e16f0f141cc83ecd549aea135ad4cfaa229))
* graft settings render in instance configuration; announcements graft 0.2.0 ([bdcb745](https://github.com/hackclub/orchard/commit/bdcb7458ddbd1b54800002126f142f17e0674557))
* grafts docs, generated graft api and slot reference, https sources in orchardctl ([5184e89](https://github.com/hackclub/orchard/commit/5184e89d891fc84d61120bd31a8afa20c83ba513))
* greenhouse runs as a graft ([7a808df](https://github.com/hackclub/orchard/commit/7a808df9cc102446361b5369d7ea0b01172e3e87))


### Bug Fixes

* grafts declare the core tables they take over so greenhouse passes doctor ([8c1cb21](https://github.com/hackclub/orchard/commit/8c1cb2162d2b48fd82a37006786a7c173b88a220))

## [1.63.2](https://github.com/hackclub/orchard/compare/frontend/v1.63.1...frontend/v1.63.2) (2026-10-12)


### Bug Fixes

* **frontend:** greenhouse plan ready card shows the plan itself ([c36b27a](https://github.com/hackclub/orchard/commit/c36b27a446032cd63a80af3ee478bcf30bdc00db))
* **frontend:** greenhouse question and permission cards stop getting clipped and match the composer ([5d735b5](https://github.com/hackclub/orchard/commit/5d735b561658159303d6455d8e0c75c1c4ef4495))

## [1.63.1](https://github.com/hackclub/orchard/compare/frontend/v1.63.0...frontend/v1.63.1) (2026-10-12)


### Bug Fixes

* **frontend:** greenhouse composer stops clipping the left half of the caret ([ba20d8f](https://github.com/hackclub/orchard/commit/ba20d8f102c65c3833571f6e5fc31e4b884b8be0))

## [1.63.0](https://github.com/hackclub/orchard/compare/frontend/v1.62.2...frontend/v1.63.0) (2026-10-10)


### Features

* **frontend:** greenhouse new machine is a three step setup with runner cards ([f16d125](https://github.com/hackclub/orchard/commit/f16d12516b3c708a276ccad43b06b16021c887b5))


### Bug Fixes

* **frontend:** greenhouse keeps your CLAUDE.md hidden until you ask to see it ([ac89ea3](https://github.com/hackclub/orchard/commit/ac89ea3b463f1f23e21acef38f1edc1e6b3716ae))
* **frontend:** greenhouse new machine uses a plain runner switch and the github repo picker ([b672bff](https://github.com/hackclub/orchard/commit/b672bff3dbfd2b43f55b46bb21a32adabad17d67))

## [1.62.2](https://github.com/hackclub/orchard/compare/frontend/v1.62.1...frontend/v1.62.2) (2026-10-10)


### Bug Fixes

* **frontend:** greenhouse sidebar hides repos and sessions while the machine is asleep ([5cc21d3](https://github.com/hackclub/orchard/commit/5cc21d3ad8d0a66860ed9da27505b1df76364c7b))
* **frontend:** greenhouse working line shows one pip and says thinking instead of starting ([0e9cf3c](https://github.com/hackclub/orchard/commit/0e9cf3c247dd20304e17615db353d7e4cb096381))

## [1.62.1](https://github.com/hackclub/orchard/compare/frontend/v1.62.0...frontend/v1.62.1) (2026-10-10)


### Bug Fixes

* **frontend:** greenhouse remove repository actually removes it and new empty repository stops reporting a fake failure ([d31a034](https://github.com/hackclub/orchard/commit/d31a03408f1d25869feb0cd7ddb8c6979020230f))

## [1.62.0](https://github.com/hackclub/orchard/compare/frontend/v1.61.2...frontend/v1.62.0) (2026-10-09)


### Features

* **frontend:** pip falls asleep with the machine and the asleep screen drops the filler copy ([7d78ee1](https://github.com/hackclub/orchard/commit/7d78ee13294571935dbcfedf831b4061615e9c13))


### Bug Fixes

* **frontend:** greenhouse chat stays pinned to the bottom when the composer dock grows ([71ff04f](https://github.com/hackclub/orchard/commit/71ff04f691947c251d413e3fcc7e8f5858abf6e7))
* **frontend:** greenhouse chat working line, typing row and composer text sit on the same grid as the transcript ([fc2fe10](https://github.com/hackclub/orchard/commit/fc2fe10bdd47e0a4076d72ed27ce120d38552495))
* **frontend:** greenhouse side panels give way so the chat stays readable on narrow windows ([03f1c88](https://github.com/hackclub/orchard/commit/03f1c8831641efa9b42d0b85252afe55e24d7b03))
* **frontend:** greenhouse tour blocks hover and scroll on the app behind it so the blur stops flickering ([d8d76f0](https://github.com/hackclub/orchard/commit/d8d76f0c6389429575803d5710261ae34a2d06c1))
* **frontend:** greenhouse tour card changes with the spotlight instead of before it ([04d3b04](https://github.com/hackclub/orchard/commit/04d3b04aedb7f7012e91fdb1eea23727669aad7b))
* **frontend:** greenhouse tour moves instantly, keeps pip on screen, shows real ports and never gets stuck at the end ([ced99fd](https://github.com/hackclub/orchard/commit/ced99fdc9a6a3db516e97f646603e92671a82922))
* **frontend:** greenhouse tour stays clickable over settings, fits narrow windows and shows live times ([21e650e](https://github.com/hackclub/orchard/commit/21e650e225d9cb612843e5241b64affa1300da1b))

## [1.61.2](https://github.com/hackclub/orchard/compare/frontend/v1.61.1...frontend/v1.61.2) (2026-10-09)


### Bug Fixes

* **frontend:** integrations harness imports the moved demo data so the build passes ([2776f6d](https://github.com/hackclub/orchard/commit/2776f6d0cf5f54465070faa50d0e254dfef70d15))
* **frontend:** prompts with attachments from other people show up live in the chat ([d0ec20b](https://github.com/hackclub/orchard/commit/d0ec20beed9719262b924692aaf167ce4230e8a2))

## [1.61.1](https://github.com/hackclub/orchard/compare/frontend/v1.61.0...frontend/v1.61.1) (2026-10-09)


### Bug Fixes

* **frontend:** cmd k opens search from inside the code editor ([175385f](https://github.com/hackclub/orchard/commit/175385f701f352a7b009b1b8e1be4eba6edd8c8a))
* **frontend:** reopening a closing overlay fades its backdrop back in instead of leaving it invisible ([5d43a6c](https://github.com/hackclub/orchard/commit/5d43a6c5dfbff1b91efdae7f9568c57d791a8e31))

## [1.61.0](https://github.com/hackclub/orchard/compare/frontend/v1.60.0...frontend/v1.61.0) (2026-10-09)


### Features

* **frontend:** greenhouse settings context section for CLAUDE.md and imported claude code setup ([e70282a](https://github.com/hackclub/orchard/commit/e70282a0af1743c03b18932fffd79a5cd3cc4f4b))
* **frontend:** greenhouse tour walks the real ui with pip, one piece at a time ([5296385](https://github.com/hackclub/orchard/commit/52963855546ecf78733e812fe1d99cd253fba835))
* **frontend:** pip the pixel mascot replaces the sprout across greenhouse ([b4ed148](https://github.com/hackclub/orchard/commit/b4ed148cb74c703a491c0b8a6bbec359b7b48604))


### Bug Fixes

* **frontend:** a stopped machine says so in the sidebar with a start button ([8ca294b](https://github.com/hackclub/orchard/commit/8ca294b549f0c316d2d0f3fdbb1165f58fee1cb9))
* **frontend:** app fonts ship as hashed woff2 and the sans is preloaded ([490b52d](https://github.com/hackclub/orchard/commit/490b52deea54e55b0ad2954f22a80d7c80cee482))
* **frontend:** closing menus stay pinned even when the positioner writes late ([04eeade](https://github.com/hackclub/orchard/commit/04eeadea72e19f065654e0dd595b90143e447a37))
* **frontend:** fork and revert live in the turn menu instead of a pill on your message ([ff458fd](https://github.com/hackclub/orchard/commit/ff458fd61deb11d9d71565e3e83089a18b5bf2f9))
* **frontend:** greenhouse dock loads the terminal after first paint ([8ca235b](https://github.com/hackclub/orchard/commit/8ca235bd7459f403e090813c32a208613cbbe91f))
* **frontend:** greenhouse env imports the chat store without the chat barrel ([6e990d1](https://github.com/hackclub/orchard/commit/6e990d14ad047aeab7b1ff8612a00c2a93db73db))
* **frontend:** greenhouse fetches sessions and the machine list in parallel ([e248fed](https://github.com/hackclub/orchard/commit/e248fedbe26cc3f16b576b614b7b635dafcd2e06))
* **frontend:** greenhouse home asks you to start your machine before showing the chat ([96d68bd](https://github.com/hackclub/orchard/commit/96d68bd5d0ec716b711dfa37e5ca00e9f9b40ab1))
* **frontend:** greenhouse loads the center pane only once a session is open ([dc25efc](https://github.com/hackclub/orchard/commit/dc25efc0dcf08d5fdd625f73f3d8926e8d47a10d))
* **frontend:** greenhouse loads yjs and the editor view when a file tab first opens ([9ade3ca](https://github.com/hackclub/orchard/commit/9ade3ca0fbda9b1db38b0e68a8e420eecdec005e))
* **frontend:** greenhouse renders without waiting on the instance features check ([e1f7cc4](https://github.com/hackclub/orchard/commit/e1f7cc498461ef1683036dd0ab931286f9686220))
* **frontend:** greenhouse sheets and settings load the first time they open ([f25bd87](https://github.com/hackclub/orchard/commit/f25bd877e3003db8c1bb85e5032c303f5cc85df1))
* **frontend:** new session creates the session right away instead of waiting for a prompt ([6eda423](https://github.com/hackclub/orchard/commit/6eda4234b63161d2fc4b2ec7d024c2567bd2b44d))
* **frontend:** posthog loads on idle instead of in the first chunk ([9922b65](https://github.com/hackclub/orchard/commit/9922b65f54c68346ba847e208f56adc929f908c4))
* **frontend:** root layout skips the components barrel and loads modals and search on demand ([c77acf1](https://github.com/hackclub/orchard/commit/c77acf15aebf8bc0c1e08874396fd0b455525dc3))
* **frontend:** the agent connects as soon as the machine runs and session setup shows centered progress ([ed99de9](https://github.com/hackclub/orchard/commit/ed99de9ab033513f1255e95d7e492df13c86ceea))

## [1.60.0](https://github.com/hackclub/orchard/compare/frontend/v1.59.0...frontend/v1.60.0) (2026-10-09)


### Features

* **frontend:** machine wake up shows its step, elapsed time and how long it took last time ([abb98ff](https://github.com/hackclub/orchard/commit/abb98ff761a7e0c8b61feba6fd2027cf7fb1e5e5))


### Bug Fixes

* **frontend:** chat boxes share the content column edges and inner padding ([cf691fa](https://github.com/hackclub/orchard/commit/cf691fa30ab5e7ad08d4ca296aaa578fb4968a56))
* **frontend:** chats show an error with retry when history fails and no empty flash before it loads ([5ff8b90](https://github.com/hackclub/orchard/commit/5ff8b902457328a1ef876f40cbcb2b736e91009c))
* **frontend:** cloning repos show up in the sidebar while they clone ([7efe60d](https://github.com/hackclub/orchard/commit/7efe60d7df7d4246beb96332b370dae2ebebdf00))
* **frontend:** greenhouse actions show a spinner and what they are doing while they run ([e351f30](https://github.com/hackclub/orchard/commit/e351f303e991d19881ada0e30d007079783f3551))
* **frontend:** greenhouse home waits for repos before launching instead of creating a blank one ([aa838b3](https://github.com/hackclub/orchard/commit/aa838b3f30e1a05d1af716b5701a1061c9b67904))
* **frontend:** greenhouse panels say why they are empty instead of loading forever ([bcdbc39](https://github.com/hackclub/orchard/commit/bcdbc398047d6c5110acb9d71de722f9ecf33142))
* **frontend:** live agent turns get the same activity header as finished ones ([d4d381e](https://github.com/hackclub/orchard/commit/d4d381ecfc86319d179c4079c55b897ecf3209b7))
* **frontend:** skeletons wait 200ms before showing so fast loads never flash ([692c8fd](https://github.com/hackclub/orchard/commit/692c8fd63fc1964f8f603f773468b069ff8f2128))

## [1.59.0](https://github.com/hackclub/orchard/compare/frontend/v1.58.1...frontend/v1.59.0) (2026-10-09)


### Features

* greenhouse repos can be removed from a machine ([a331497](https://github.com/hackclub/orchard/commit/a3314970d4e33047baa3ff0846be1b648285d7bc))


### Bug Fixes

* **frontend:** greenhouse panel tabs shrink so the file actions stay on screen ([fbccf02](https://github.com/hackclub/orchard/commit/fbccf021ca2960f3d9a3efeedb0a210447424574))
* **frontend:** greenhouse sessions load their own chat first with cached models ([a3128aa](https://github.com/hackclub/orchard/commit/a3128aa64c05c860d96772b525493be1843c9980))
* **frontend:** menus and popovers close in place instead of jumping ([141f215](https://github.com/hackclub/orchard/commit/141f2157736c8189dbae6867f9391e1a58c3a25e))
* **frontend:** repo picker loads in parallel, caches, and prefetches in greenhouse ([60ae48a](https://github.com/hackclub/orchard/commit/60ae48a28f6ed91cc221d4fb1d3869cd5aa12dd6))
* greenhouse clones use your github token and report failures ([4af72a4](https://github.com/hackclub/orchard/commit/4af72a42cd2fada2267bf5709b8f4596eba2743b))

## [1.58.1](https://github.com/hackclub/orchard/compare/frontend/v1.58.0...frontend/v1.58.1) (2026-10-09)


### Bug Fixes

* ci db tests use the throwaway service postgres through TEST_DATABASE_URL, terminals show one status, context menus leave no focus ring ([a556e8f](https://github.com/hackclub/orchard/commit/a556e8f4819a22f4cc07468377976517a196ec3c))
* database volumes show capacity to a tenth of a GB so a 1Gi expand is visible, the data size stat says what it is, and a days old crash stops marking a db unhealthy ([b14df88](https://github.com/hackclub/orchard/commit/b14df889b4db79eba82375503dac6e5d02243590))
* deleted greenhouse chats drop from every client ([e5de549](https://github.com/hackclub/orchard/commit/e5de54939aba322a62315808489a744ca9bfc0ed))
* greenhouse chats match worktrees through the resolved home path ([a157579](https://github.com/hackclub/orchard/commit/a157579d0158f838113e7aa6c3325d855fe51072))
* new greenhouse chat starts a stopped machine ([9929690](https://github.com/hackclub/orchard/commit/9929690a71b27cc3f1ea3dc888ae244c728cc7d3))
* transcript chips can be added again after removal ([4438bbd](https://github.com/hackclub/orchard/commit/4438bbd8d4cd09a1fd154e0f0bafec7340a88f42))

## [1.58.0](https://github.com/hackclub/orchard/compare/frontend/v1.57.0...frontend/v1.58.0) (2026-10-09)


### Features

* greenhouse chat tabs can be deleted from their close button, with a confirm ([7909a5c](https://github.com/hackclub/orchard/commit/7909a5ce4c2a88e724f9d862491f6ec149ab6352))
* greenhouse composer runs claude code style slash commands plus the repo's own opencode commands ([4dfec12](https://github.com/hackclub/orchard/commit/4dfec12b97acd5e9638c71dc540c39cb65ae0c7d))
* greenhouse multiplayer file editing with one owner per doc, agent edits merged as diffs, per user undo, offline safe reconnects, live cursors and a sync status; questions wait on whoever prompted, remote prompts show live, and session menus open ([68e3046](https://github.com/hackclub/orchard/commit/68e304668ff2b9324516ddcc9a3b5bae20ff9f4d))
* greenhouse transcript shows the agent working live inside its turn with a pixel sprout and timer, conductor style step rows that collapse when done, a message rail to jump around, and a new chat screen that attaches transcripts and plans ([0d6a3b2](https://github.com/hackclub/orchard/commit/0d6a3b21db57e30e65f50346ed749cc3f653d4e8))


### Bug Fixes

* greenhouse machine usage loads instead of restarting its request every time the machine list refreshes, and the server never hangs on a stuck exec ([ffc9b1d](https://github.com/hackclub/orchard/commit/ffc9b1d57cc08a8f1be1b893f8807c6e7f7aef22))
* greenhouse presence colours come from the live palette index, so avatars stop crashing the workspace and other people's messages show without a refresh ([21e8ff8](https://github.com/hackclub/orchard/commit/21e8ff8240ea6548762c02dcc7e4e1b5227d916f))
* greenhouse question cards list options as a clean bordered list with descriptions under labels, key hints and a radio dot ([e49bfad](https://github.com/hackclub/orchard/commit/e49bfad12a5439de24f1f2f48d2de3cb8461ee3e))
* terminal predictions retract when their row changes, scrolls or clears, never outlive a failed write, and stay pinned after repaints ([28ce913](https://github.com/hackclub/orchard/commit/28ce913e33276e3c697e96819128f2927230028d))

## [1.57.0](https://github.com/hackclub/orchard/compare/frontend/v1.56.1...frontend/v1.57.0) (2026-10-09)


### Features

* greenhouse answers agent permissions, questions and plan handoffs inline, repos get icons, and the title bar tells machines from repos ([b2736fe](https://github.com/hackclub/orchard/commit/b2736fe5397d1386a3a6d4d9d459e8b2a6998691))
* greenhouse clones repositories with the same account then repo picker as new deployments ([593979d](https://github.com/hackclub/orchard/commit/593979d637aec730fbf4b152ecbe0b9c6aa5664f))
* greenhouse gets a title bar with floating panels, two line sessions you can delete, a settings dialog with appearance and usage, live cpu and memory for every machine, and a calmer home ([5640c07](https://github.com/hackclub/orchard/commit/5640c070a01a0cc6b58a8890458f62525acb2b8f))
* greenhouse model switcher with favourites and effort, mcp server manager, context and claude usage popover, and machine usage in the menu ([de256d1](https://github.com/hackclub/orchard/commit/de256d160c0406d7a48eefec77efed474370f4de))
* greenhouse settings for sending, steering, sounds, notifications, fonts, git and agents, an ide sidebar with orchard touches, and no more absolutely right ([b29e011](https://github.com/hackclub/orchard/commit/b29e011fae7abf076d40c2f0c1c6df1195cf7dd3))
* greenhouse wakes the sandbox with a pixel art sprout growing in a pot instead of a boot checklist ([51e3474](https://github.com/hackclub/orchard/commit/51e3474542f4ad99b3c57e358abd3b68e7aa73b0))
* share and machine settings sheets are short step flows with almost no copy, and avatars no longer render full size ([60aae45](https://github.com/hackclub/orchard/commit/60aae4592fbbfd2cd6cc05fc28b84c254712d477))
* vercel greenhouse machines keep their home on a per machine drive and snapshots never expire ([7bc0585](https://github.com/hackclub/orchard/commit/7bc058559d25ed6f414d0c17ae9c36445464477a))


### Bug Fixes

* greenhouse editor keeps focus so cmd s and editor shortcuts work, no animated caret, repos read as headers over indented workspaces, calmer setup pane ([5379f9c](https://github.com/hackclub/orchard/commit/5379f9c1a547b3389a057c9b5e79b16b7836edea))
* greenhouse machine list polls while a machine is starting, stopping or applying ([4518647](https://github.com/hackclub/orchard/commit/4518647f1456e9f79b96212b2fa717ee8d812298))
* greenhouse machine settings are one page with name, ssh key, people, setup script, projects and the danger zone ([969fc02](https://github.com/hackclub/orchard/commit/969fc029cb93928a7b2618593a4275edc13d4d4a))
* greenhouse nav, usage tab and settings follow the instance sandboxes setting instead of a build time env var ([48697ff](https://github.com/hackclub/orchard/commit/48697ff64ef1046f046e085c9f6d790c47ed686b))
* greenhouse panels sit flush with straight edges and hairline dividers instead of floating cards ([490d1e9](https://github.com/hackclub/orchard/commit/490d1e9a2901153feaf3e90562b7e5b8f05b401c))
* greenhouse session rows are one line with just the title and when it last changed ([fa9690d](https://github.com/hackclub/orchard/commit/fa9690d6ef894051cfdd9df172f3978566e4841a))
* greenhouse sessions open instantly, chats get live updates from worktrees, agent errors show, ports hide infrastructure, agents can write setup scripts and sandbox terminals predict keystrokes ([a96b6ac](https://github.com/hackclub/orchard/commit/a96b6acc4600aa914d12d39db32fd76b5f48097e))
* greenhouse setup and run terminals wait for their scripts, one deduped model picker grouped by family, and a cleaner composer caret ([fb18b1d](https://github.com/hackclub/orchard/commit/fb18b1d386b432628513fc430c2f9a63022671b9))
* greenhouse sidebar row highlights keep a small gap so neighbouring rows never touch ([8acff55](https://github.com/hackclub/orchard/commit/8acff55fecb7220d9184abc6366db10a4d3fcc3a))
* org dashboard styles no longer leak into greenhouse after visiting it, machine switcher shows a server glyph with a status badge ([e993dce](https://github.com/hackclub/orchard/commit/e993dceb91b0da0528f1cf9476aa04fb63ba969c))

## [1.56.1](https://github.com/hackclub/orchard/compare/frontend/v1.56.0...frontend/v1.56.1) (2026-10-09)


### Bug Fixes

* give the frontend image build a 4gb heap so the monaco bundle fits ([846bdcf](https://github.com/hackclub/orchard/commit/846bdcf291dae134fe984085e4d480f9b8853ba4))

## [1.56.0](https://github.com/hackclub/orchard/compare/frontend/v1.55.0...frontend/v1.56.0) (2026-10-08)


### Features

* greenhouse chat follows one grid with a single activity row per turn ([0ec2161](https://github.com/hackclub/orchard/commit/0ec2161cdfd052c670c5fe3f0a068cf293a65705))
* greenhouse is a full ide with sessions, monaco, a shared chat thread, terminals and host and guest sharing ([ca7b335](https://github.com/hackclub/orchard/commit/ca7b335d0f740aad76ecec0b04b451f49a4bb9a4))
* greenhouse keeps share and slack tokens out of analytics, shows admins a lifecycle only view, and refreshes credits ([ea01fbc](https://github.com/hackclub/orchard/commit/ea01fbc0e6a42fc72e548b588b0eccbaa402c6b5))
* greenhouse previews, project links, forks, share viewer, account linking, issue picker and admin settings in the ui ([44317b4](https://github.com/hackclub/orchard/commit/44317b4fc2e338abf0af86ebf3f46714f48ae01b))
* greenhouse shell follows the hig rules, discloses what sharing grants, and lets everyone push as themselves ([9512856](https://github.com/hackclub/orchard/commit/9512856edfab6cd1d17f9bfd1672ab48f35a8133))


### Bug Fixes

* map the slack link preview route in cli parity and format greenhouse docs ([2b54257](https://github.com/hackclub/orchard/commit/2b54257e2d63c569d92419af9a2612607121acb6))

## [1.55.0](https://github.com/hackclub/orchard/compare/frontend/v1.54.0...frontend/v1.55.0) (2026-10-08)


### Features

* deleting a project or environment tears down everything it owned, asks you to type its name, and audits every child ([0357a83](https://github.com/hackclub/orchard/commit/0357a83175e4eb963436c605ebd5bdbdea843b47))
* the storage tab shows what the cluster actually provisioned and whether a resize is still waiting ([8c86cf5](https://github.com/hackclub/orchard/commit/8c86cf58577438fc5ee6ddb4c7661dc25eed6a77))

## [1.54.0](https://github.com/hackclub/orchard/compare/frontend/v1.53.0...frontend/v1.54.0) (2026-10-08)


### Features

* require single sign-on for a whole instance, sessions that got in another way are signed out when enforcement turns on ([0db4711](https://github.com/hackclub/orchard/commit/0db471187f5e8978f23a43ab903e449d2f2b9701))

## [1.53.0](https://github.com/hackclub/orchard/compare/frontend/v1.52.0...frontend/v1.53.0) (2026-10-08)


### Features

* terminal keystrokes draw instantly on high latency links, predictions start on the first key and cover backspace and enter ([a1c48cc](https://github.com/hackclub/orchard/commit/a1c48cc81bc6e64031b84c60a1bd1d89ad71e3cd))
* web terminal renders with wterm on the ghostty core, crisp dom text at any zoom ([2c23674](https://github.com/hackclub/orchard/commit/2c23674bd472c3d0ae7259c56c69cfa9ea130187))

## [1.52.0](https://github.com/hackclub/orchard/compare/frontend/v1.51.0...frontend/v1.52.0) (2026-10-07)


### Features

* a build finishes when the image is applied, not when the pods are ready ([cb7fc1f](https://github.com/hackclub/orchard/commit/cb7fc1fbfdc0f5570c32a50e9a65b0d5c3e9bbb0))

## [1.51.0](https://github.com/hackclub/orchard/compare/frontend/v1.50.0...frontend/v1.51.0) (2026-10-07)


### Features

* playwright smoke test for the web terminal on chromium, webkit and firefox ([87d087d](https://github.com/hackclub/orchard/commit/87d087d489fb011c61720fad65a696c4d50b7ce2))
* pod shell reattach restores an exact screen snapshot and speaks protocol v2 ([7cbfd19](https://github.com/hackclub/orchard/commit/7cbfd19ca25530659337465a8601fe8586c84cb3))
* shell tabs survive a reload, sandbox shells resize, cli sends its size, gpu rendering toggle ([0b713f1](https://github.com/hackclub/orchard/commit/0b713f1a58e0049c3e7f8ae6a7cd027a657c4d59))


### Bug Fixes

* lint in the terminal smoke test ([84a7c1d](https://github.com/hackclub/orchard/commit/84a7c1d0d23acc4fce05c02e18dd66f690e79912))

## [1.50.0](https://github.com/hackclub/orchard/compare/frontend/v1.49.0...frontend/v1.50.0) (2026-10-07)


### Features

* web terminal on xterm.js with overlay predictions and stable database consoles ([f743331](https://github.com/hackclub/orchard/commit/f743331f72ffb1b8dec6912c9e4fc5f1dd34ec98))

## [1.49.0](https://github.com/hackclub/orchard/compare/frontend/v1.48.0...frontend/v1.49.0) (2026-10-07)


### Features

* add registry credentials from the image card and require encryption at rest for tokens ([e697d5d](https://github.com/hackclub/orchard/commit/e697d5d624636481a7a4fab3aa6254361062f9e7))

## [1.48.0](https://github.com/hackclub/orchard/compare/frontend/v1.47.0...frontend/v1.48.0) (2026-10-07)


### Features

* per-project registry credentials for pulling private images ([3b28852](https://github.com/hackclub/orchard/commit/3b28852869cb2d343ad8c534e6962a4757392ef1))

## [1.47.0](https://github.com/hackclub/orchard/compare/frontend/v1.46.0...frontend/v1.47.0) (2026-10-04)


### Features

* **mcp:** accept API tokens as bearer credentials ([3e28db5](https://github.com/hackclub/orchard/commit/3e28db5e4be3f189e9903805e221bb3ba4a5c89e))

## [1.46.0](https://github.com/hackclub/orchard/compare/frontend/v1.45.0...frontend/v1.46.0) (2026-10-04)


### Features

* a database near a full disk goes read-only instead of growing or dying ([8558b0f](https://github.com/hackclub/orchard/commit/8558b0f1fae04e23b98965cbff966171ef60d408))
* databases grow their volume before it fills, and never go unwatched ([a0e2815](https://github.com/hackclub/orchard/commit/a0e28153ba05816b1524818e12f4c828f1cb5a63))
* pause live logs while idle and hidden ([#112](https://github.com/hackclub/orchard/issues/112)) ([afb0cbe](https://github.com/hackclub/orchard/commit/afb0cbe2ad7428dfbcfacd98c6a7631a5c4cc8b7))


### Bug Fixes

* the project page judges a database by its current state, not lifetime restarts ([0828c80](https://github.com/hackclub/orchard/commit/0828c802356cc58aa9f0e80bf42f810ba9d55e59))

## [1.45.0](https://github.com/hackclub/orchard/compare/frontend/v1.44.2...frontend/v1.45.0) (2026-09-30)


### Features

* opt-in anonymous usage reports for self-hosted instances ([91bbb19](https://github.com/hackclub/orchard/commit/91bbb19010cb72518a09b1556740b16347aa9823))


### Bug Fixes

* database storage expansion resizes volumes directly, wal archives in parallel, disk pressure alerts ([577c5a4](https://github.com/hackclub/orchard/commit/577c5a47bf050d700f31fa5c85ba91d99f555edc))

## [1.44.2](https://github.com/hackclub/orchard/compare/frontend/v1.44.1...frontend/v1.44.2) (2026-09-29)


### Bug Fixes

* the engine banner waits out watch blips and shard handoffs ([babaaba](https://github.com/hackclub/orchard/commit/babaabae4d9edde79b67ce685e5f7ad8e35ff1b3))

## [1.44.1](https://github.com/hackclub/orchard/compare/frontend/v1.44.0...frontend/v1.44.1) (2026-09-29)


### Bug Fixes

* outbound fetches pin dns at connect time, job run snapshots encrypt secret values, organization backup keys never leave the database by default, and the protect page stops naming the project ([7278788](https://github.com/hackclub/orchard/commit/7278788dbe3ac1f69ec095a977b85f03ea2ad968))
* the r2 proxy refuses copies, bucket writes and out-of-prefix deletes, cookie sessions cannot mutate from other origins, trusted images are docker hub only, the mcp consent page and asset proxy pin their origins, the cli token never enters a url, logout is a post, and the k3s kubeconfig is private ([90ac6fc](https://github.com/hackclub/orchard/commit/90ac6fcf5bafc0b05488449bdd72ece7c32e88d4))

## [1.44.0](https://github.com/hackclub/orchard/compare/frontend/v1.43.0...frontend/v1.44.0) (2026-09-28)


### Features

* a credits page with live contributors, and third-party notices in every app, image and binary ([168c584](https://github.com/hackclub/orchard/commit/168c584bc5de82dd085d6148c54f44f8f61ebc37))
* a stopped app holds its pushes, start builds the newest one, and redeploy starts it ([2fd976f](https://github.com/hackclub/orchard/commit/2fd976f30f1edd865b5947ded6b7e2603e5b8451))
* an anomalies card on projects, apps and databases that names what is wrong and the one action that helps ([4dc261f](https://github.com/hackclub/orchard/commit/4dc261fb7f5d980f962802d70a9adbed03984dff))
* builds record when the job was submitted and scheduled, and the progress view shows where the time went ([0dfe05d](https://github.com/hackclub/orchard/commit/0dfe05d4fc697535d42a94769da922c7c03cefcc))
* database stats and cluster state mirrored by the informer so the page never flickers, with the postgres logo ([4b68095](https://github.com/hackclub/orchard/commit/4b680953da7fb183c0fe3d86e2db8e612aa59a0f))
* redirects can be edited in place, including the domain, from the app, the cli and mcp ([0b0ded2](https://github.com/hackclub/orchard/commit/0b0ded26f40a8dbb54ded854d9511a0ae6355251))
* the command palette searches every organization you belong to and switches on select ([6c6b41d](https://github.com/hackclub/orchard/commit/6c6b41d92d4159ac8f0e2b3e9206082d5f376c5e))


### Bug Fixes

* metrics see blue green pods and environment namespaces, report the store being down, and count protected traffic ([4e90114](https://github.com/hackclub/orchard/commit/4e90114a44b824c60bf7a6a3a9ce7cbbd6f6ec35))
* modals center in the content area at every width, sidebar var owned by the width effect ([48715b2](https://github.com/hackclub/orchard/commit/48715b2279e6ea49bfb3a6c370e76a3cb8fb9a97))
* project hero keeps one height across tabs and the tab bar never wraps ([64f598a](https://github.com/hackclub/orchard/commit/64f598aaf576fd89c76a819d699feea032736d28))
* rename modal gets an icon, a labelled field and a live before and after ([8b10d82](https://github.com/hackclub/orchard/commit/8b10d82bfc79af9dcff7c4552de910a4038b530c))

## [1.43.0](https://github.com/hackclub/orchard/compare/frontend/v1.42.0...frontend/v1.43.0) (2026-09-28)


### Features

* a superadmin picks their sign-in method instead of the login card picking for them ([54018a6](https://github.com/hackclub/orchard/commit/54018a69b6659dd3d38c38078bdc4ab0beef521a))


### Bug Fixes

* the login card offers the password when a passkey exists and the passkey when a password does ([19b72b0](https://github.com/hackclub/orchard/commit/19b72b0a8ec1e9a3d3a086e558a532b86c8eb64b))

## [1.42.0](https://github.com/hackclub/orchard/compare/frontend/v1.41.0...frontend/v1.42.0) (2026-09-27)


### Features

* activity timeline per app with live audit events ([8abc9e4](https://github.com/hackclub/orchard/commit/8abc9e4603f01c52cec168ff669cc6d697224785))
* an instance backup bucket backs every database whose organization has none, and a leader-only pass brings existing clusters in ([250791e](https://github.com/hackclub/orchard/commit/250791e7c47470025268eef54b84e1fde6cf857e))
* auto-deploy for git providers registers the forge webhook, with docs for providers, score and terraform ([32d6a37](https://github.com/hackclub/orchard/commit/32d6a37df2c7d357e1e98576416780684e9e44ec))
* git providers per user with instance-registered oauth apps and per-connection webhook secrets ([b5584ac](https://github.com/hackclub/orchard/commit/b5584ac18baaedf5a42dc654be590eb3360341ef))
* next steps as a compact tips stack in the overview side column ([7204f05](https://github.com/hackclub/orchard/commit/7204f05ce8593e9009d2eeee1a5082bb2c5b04c1))
* palette actions with frecency, orchard top and orchard console ([5dd7480](https://github.com/hackclub/orchard/commit/5dd7480321191214ab73e3184954704be219db1a))
* public status pages with hosts, derived from crash state, replicas and alerts ([efa60a9](https://github.com/hackclub/orchard/commit/efa60a97818e96fcaad53ef5eae94207a015b7e9))
* resource bindings so apps follow a database across restores and password rotation ([ad9c7f4](https://github.com/hackclub/orchard/commit/ad9c7f4e5c8b73a24160d29da955b9e1c9934fd9))
* rollout gate with auto rollback, blue/green deploys and releases ([7cc9bc1](https://github.com/hackclub/orchard/commit/7cc9bc1068cff1dbb837d0f99d2e8ebe4018e7ad))
* score.yaml workloads and a terraform and opentofu provider on the cli api client ([33db897](https://github.com/hackclub/orchard/commit/33db89754e915b13ec0d40bcee4445a474108b6e))
* sound cues for finished builds behind an accessibility setting ([ff31e0a](https://github.com/hackclub/orchard/commit/ff31e0af3cf25a51de4a3d19c1371521c810e872))
* threshold alerts on app metrics with a shared metrics client ([e36774c](https://github.com/hackclub/orchard/commit/e36774c484955b5b68593b97b74284233ce14395))

## [1.41.0](https://github.com/hackclub/orchard/compare/frontend/v1.40.0...frontend/v1.41.0) (2026-09-25)


### Features

* add role select for new project members ([#96](https://github.com/hackclub/orchard/issues/96)) ([560c579](https://github.com/hackclub/orchard/commit/560c579b28aced0da67140544fcdab1287f0683a))
* generate default avatars with blobatar ([c907888](https://github.com/hackclub/orchard/commit/c9078880ea9fcb864cb421d85b28517bfffe64ce))
* make blobatars react to state, and follow the cursor on the settings hero ([5bd8055](https://github.com/hackclub/orchard/commit/5bd805572883071b4f38469b0d19cfc80d7d373c))


### Bug Fixes

* loading panel for metrics + HTTP tracing ([#95](https://github.com/hackclub/orchard/issues/95)) ([b2c7203](https://github.com/hackclub/orchard/commit/b2c72030c3b9bb62b17ff57d12134d860ddbbd57))

## [1.40.0](https://github.com/hackclub/orchard/compare/frontend/v1.39.1...frontend/v1.40.0) (2026-09-22)


### Features

* add a dev-only picker for pointing at ui source ([d8764e0](https://github.com/hackclub/orchard/commit/d8764e02fd7fede0ac001dfdcfb184c7c276e339))
* draw the project card divider open and closed from the centre ([54724b0](https://github.com/hackclub/orchard/commit/54724b0ab67072385b5c6ecfa770616d40fa808f))
* fade the settings columns as they scroll ([8d2b993](https://github.com/hackclub/orchard/commit/8d2b993acee7a11e9502834d71c16a1d9849d606))
* move project transfer and deletion into a settings tab ([16872b9](https://github.com/hackclub/orchard/commit/16872b92acb59d53f065dc11fcea58f65ee77806))
* rebuild the compact list as a denser version of the expanded cards ([f185a00](https://github.com/hackclub/orchard/commit/f185a0066a9a73deea3fa51175600fbe21cc402b))
* rebuild the customize project modal ([0c10f50](https://github.com/hackclub/orchard/commit/0c10f508ed6c81b7993ee247bbf063355cb775d8))
* rebuild the new project page around the source cards ([f2b9554](https://github.com/hackclub/orchard/commit/f2b9554bf8918567292028589a401fdca4d5a1ce))
* rebuild the settings identity header ([ff131b6](https://github.com/hackclub/orchard/commit/ff131b6d66215750f1b8a719a736cd493259fae8))
* transcode buildkit rawjson progress into the build log ([c4afb30](https://github.com/hackclub/orchard/commit/c4afb30f270d4ff484e87875a4f5b12c2a34bba8))


### Bug Fixes

* guarantee readable contrast on every generated theme ([6b67c50](https://github.com/hackclub/orchard/commit/6b67c50cb59337367a6bef25543333c160d94548))
* hide the search placeholder while the field has focus ([e301bd1](https://github.com/hackclub/orchard/commit/e301bd1e23b0edc8c0aae92cd0a2434cdf67125c))
* stop pinned colours from outvoting the light and dark modes ([e483c5f](https://github.com/hackclub/orchard/commit/e483c5f2249c17df369438bc77115d5bccd8881c))
* stop rewriting unchanged dashboard rows on every refetch ([6ffdfa2](https://github.com/hackclub/orchard/commit/6ffdfa2cd945c49bd54f1331e189a6477bf632f5))

## [1.39.1](https://github.com/hackclub/orchard/compare/frontend/v1.39.0...frontend/v1.39.1) (2026-09-21)


### Bug Fixes

* only show the turnstile widget when a challenge is actually needed ([e3eac3f](https://github.com/hackclub/orchard/commit/e3eac3f5763f07d2534080d8841738f854b34032))

## [1.39.0](https://github.com/hackclub/orchard/compare/frontend/v1.38.2...frontend/v1.39.0) (2026-09-21)


### Features

* optional cloudflare turnstile on the auth pages ([4a435dd](https://github.com/hackclub/orchard/commit/4a435dd07b511ca16bbaa82175a3862659412c40))

## [1.38.2](https://github.com/hackclub/orchard/compare/frontend/v1.38.1...frontend/v1.38.2) (2026-09-20)


### Bug Fixes

* enforce ratelimits across the board ([#89](https://github.com/hackclub/orchard/issues/89)) ([145fa8f](https://github.com/hackclub/orchard/commit/145fa8ffe3ae6e1e670064146f5ed6dcc1f56c1f))

## [1.38.1](https://github.com/hackclub/orchard/compare/frontend/v1.38.0...frontend/v1.38.1) (2026-09-18)


### Bug Fixes

* refetch live pods when the page loads, not on every deployment update ([b93ff83](https://github.com/hackclub/orchard/commit/b93ff839c7281b9a8cdf7c442c2aae7ec308aca9))

## [1.38.0](https://github.com/hackclub/orchard/compare/frontend/v1.37.0...frontend/v1.38.0) (2026-09-18)


### Features

* further harden deployment rollout handling ([#85](https://github.com/hackclub/orchard/issues/85)) ([e9787a0](https://github.com/hackclub/orchard/commit/e9787a053ce8a17449d4372d5aef1f55a8bf0ac9))


### Bug Fixes

* show the replica count kubernetes is running, not orchard's intent ([35d95e5](https://github.com/hackclub/orchard/commit/35d95e57b556f297d1a2f3954f2d32dc79a30090))
* stop reporting impossible cpu percentages against the wrong pod budget ([c03e5f1](https://github.com/hackclub/orchard/commit/c03e5f1008bc393afe75fabd291de7797cf9217b))

## [1.37.0](https://github.com/hackclub/orchard/compare/frontend/v1.36.0...frontend/v1.37.0) (2026-09-18)


### Features

* persist the dockerfile build stage and expose it in the ui, mcp and cli ([8575b56](https://github.com/hackclub/orchard/commit/8575b566b7460c1f961f6b9a8e98e719b2ddb1b0))
* run a start command on dockerfile and image deployments ([aea28bd](https://github.com/hackclub/orchard/commit/aea28bd8725d66451a693da7da62c6eb156278d9))

## [1.36.0](https://github.com/hackclub/orchard/compare/frontend/v1.35.2...frontend/v1.36.0) (2026-09-17)


### Features

* use better deploy strat ([#82](https://github.com/hackclub/orchard/issues/82)) ([5d87aa5](https://github.com/hackclub/orchard/commit/5d87aa54499c72bac03b61a327dab016d4342d74))


### Bug Fixes

* anchor the build timer to the build start, not the row's updatedAt ([e245ddf](https://github.com/hackclub/orchard/commit/e245ddff3d6b4769bf66d9b7d6623a1b0aee240e))
* database breadcrumbs ([#83](https://github.com/hackclub/orchard/issues/83)) ([0514180](https://github.com/hackclub/orchard/commit/051418067e35928f574b587a9dc09bc2ca896974))

## [1.35.2](https://github.com/hackclub/orchard/compare/frontend/v1.35.1...frontend/v1.35.2) (2026-09-17)


### Bug Fixes

* resolve namespaces through environments, not just the project ([48c5300](https://github.com/hackclub/orchard/commit/48c5300abde209cbc2a5cbc1c699c44b8c2eca3c))

## [1.35.1](https://github.com/hackclub/orchard/compare/frontend/v1.35.0...frontend/v1.35.1) (2026-09-17)


### Bug Fixes

* list every branch in the branch pickers, not just the selected one ([0ebbf3c](https://github.com/hackclub/orchard/commit/0ebbf3c30a4fdf0c6d643d8f2463079ea5db05eb))
* slugify template name params instead of rejecting spaces ([0c856a1](https://github.com/hackclub/orchard/commit/0c856a1267e3a1da927ac87aa8246951c25f102e))

## [1.35.0](https://github.com/hackclub/orchard/compare/frontend/v1.34.0...frontend/v1.35.0) (2026-09-16)


### Features

* link domains to redirect to ([#72](https://github.com/hackclub/orchard/issues/72)) ([77c1c46](https://github.com/hackclub/orchard/commit/77c1c4682a024d9b6a21168da0097b399a9371f9))

## [1.34.0](https://github.com/hackclub/orchard/compare/frontend/v1.33.0...frontend/v1.34.0) (2026-09-16)


### Features

* **auth:** sign in with a host-minted link or a superadmin password ([3b6f20c](https://github.com/hackclub/orchard/commit/3b6f20c07bac939e25a0fa11a3eb2fbb8d5bca10))
* **setup:** offer a password where a passkey cannot be created ([9f9c8c7](https://github.com/hackclub/orchard/commit/9f9c8c7e25cf56c04f5ff17eaf257b12b1d4f8ac))

## [1.33.0](https://github.com/hackclub/orchard/compare/frontend/v1.32.0...frontend/v1.33.0) (2026-09-15)


### Features

* **frontend:** rebuild themes around a collaborative colour wheel ([5f4abfe](https://github.com/hackclub/orchard/commit/5f4abfe5165aba87c0313058971c02ca3040ef03))

## [1.32.0](https://github.com/hackclub/orchard/compare/frontend/v1.31.0...frontend/v1.32.0) (2026-09-15)


### Features

* **install:** let lan mode serve on ports other than 80 and 443 ([76f50ba](https://github.com/hackclub/orchard/commit/76f50ba8f077b67a39a5a228224a2b872214ada4))


### Bug Fixes

* **api:** return the URL for every ingress instead of letting clients guess it ([41226d7](https://github.com/hackclub/orchard/commit/41226d7f6edbcfe44af39bd06602eaa301fa7cd5))

## [1.31.0](https://github.com/hackclub/orchard/compare/frontend/v1.30.0...frontend/v1.31.0) (2026-09-15)


### Features

* allow users to stop apps ([#61](https://github.com/hackclub/orchard/issues/61)) ([d45734a](https://github.com/hackclub/orchard/commit/d45734ad527fa868c0734c2c312c4db002803883))
* **frontend:** add database storage expansion controls ([#59](https://github.com/hackclub/orchard/issues/59)) ([773b815](https://github.com/hackclub/orchard/commit/773b8154ea0b5183f321199974d4414f3ec8ac74))


### Bug Fixes

* **frontend:** correct the stop confirm styling and the scale toast ([ef935b0](https://github.com/hackclub/orchard/commit/ef935b0890bacf1c32614df4e9738e355bbcd6cc))
* **frontend:** survive an empty storage expand response ([76a4c6e](https://github.com/hackclub/orchard/commit/76a4c6e3fbd03179142eca8c87203429e292ba6c))

## [1.30.0](https://github.com/hackclub/orchard/compare/frontend/v1.29.0...frontend/v1.30.0) (2026-09-15)


### Features

* let superadmins create unlimited sandboxes ([d30164e](https://github.com/hackclub/orchard/commit/d30164e70d2978c7c8aa776d9ef01979b7c11596))


### Bug Fixes

* measure sandbox max lifetime from the current run, not the row's age ([f8eb41c](https://github.com/hackclub/orchard/commit/f8eb41c10f87fee6ec68840e7eabc5357c3ed668))

## [1.29.0](https://github.com/hackclub/orchard/compare/frontend/v1.28.2...frontend/v1.29.0) (2026-09-15)


### Features

* **frontend:** mouse, paste, zoom, titles and a settings menu for the pod shell ([1817925](https://github.com/hackclub/orchard/commit/181792550b2984c93e2be4cd595188145fb7b725))
* **frontend:** predictive local echo for the pod shell ([9fc5f56](https://github.com/hackclub/orchard/commit/9fc5f567c574aa86c60b121e8b3cb2ab3c65672c))
* **frontend:** render terminals in jetbrains mono ([bc8feaa](https://github.com/hackclub/orchard/commit/bc8feaaae5da4677964749d08c78c0518c9a625e))
* **server:** durable pod shell sessions that survive a dropped connection ([89309ff](https://github.com/hackclub/orchard/commit/89309ff9f0d0a5b8843879ce0b11e63829714be1))


### Bug Fixes

* **frontend:** keep pod shells alive across console tabs and guard stale sockets ([2e421a5](https://github.com/hackclub/orchard/commit/2e421a53a15f1ba5dbb19d837a583d9817913b1d))
* **frontend:** render the terminal in the system mono instead of space mono ([f537274](https://github.com/hackclub/orchard/commit/f537274a83d4667b02f7f3a532ac987cfe2bfcec))
* **server:** exec text frames are control only, real upstream backpressure, forced resize ([54a88fc](https://github.com/hackclub/orchard/commit/54a88fc52697e4f88d27e6929e0ce4edb0bc7e1f))

## [1.28.2](https://github.com/hackclub/orchard/compare/frontend/v1.28.1...frontend/v1.28.2) (2026-09-15)


### Bug Fixes

* **frontend:** stop swallowing every keystroke in the pod shell ([b3be0bb](https://github.com/hackclub/orchard/commit/b3be0bbecf9cd9f6179eb0407cfb4aef453e1660))
* **server:** stop the pod shell reconnect loop and surface exec failures ([a6ef5bd](https://github.com/hackclub/orchard/commit/a6ef5bdd61c5e2a33d7e545ccff84eb5ecd2600a))

## [1.28.1](https://github.com/hackclub/orchard/compare/frontend/v1.28.0...frontend/v1.28.1) (2026-09-15)


### Bug Fixes

* **frontend:** make the live logs button actually follow ([69ef413](https://github.com/hackclub/orchard/commit/69ef413c0e607c423f3cda8275f6e9c40f3a7049))

## [1.28.0](https://github.com/hackclub/orchard/compare/frontend/v1.27.3...frontend/v1.28.0) (2026-09-15)


### Features

* make consoles follow the theme and improve log timestamps ([#52](https://github.com/hackclub/orchard/issues/52)) ([586d4d7](https://github.com/hackclub/orchard/commit/586d4d7a118820d3e34ecb46c0faeb9e7ee448c0))
* **server:** make the pod shell fast, reconnecting and colour-capable ([d428970](https://github.com/hackclub/orchard/commit/d428970618d3b9232c53781f8a468bd9428ca239))
* **server:** tell people when something signs in to their account ([f18f117](https://github.com/hackclub/orchard/commit/f18f117d079399033c5100a2515ae1a3ccbf5ac5))


### Bug Fixes

* **server:** give the pod shell its real size, a heartbeat and no nagle ([254dc97](https://github.com/hackclub/orchard/commit/254dc970ecc17a8d2b8b3e104a47bb9df998abf4))

## [1.27.3](https://github.com/hackclub/orchard/compare/frontend/v1.27.2...frontend/v1.27.3) (2026-09-14)


### Bug Fixes

* make the setup flow honest about github and app domains ([fe028da](https://github.com/hackclub/orchard/commit/fe028daf2ad22cbefec9a7d325567703ed529a61))

## [1.27.2](https://github.com/hackclub/orchard/compare/frontend/v1.27.1...frontend/v1.27.2) (2026-09-14)


### Bug Fixes

* **frontend:** restore the setup overture's original pacing ([cf9cae5](https://github.com/hackclub/orchard/commit/cf9cae5ac39e37094e31478c5d58055905672745))

## [1.27.1](https://github.com/hackclub/orchard/compare/frontend/v1.27.0...frontend/v1.27.1) (2026-09-14)


### Bug Fixes

* **frontend:** let the setup scene land instead of cutting to the card ([eeb983d](https://github.com/hackclub/orchard/commit/eeb983da42d9cb21976a0a4657252df4553602c7))

## [1.27.0](https://github.com/hackclub/orchard/compare/frontend/v1.26.1...frontend/v1.27.0) (2026-09-14)


### Features

* probe apps with the HEALTHCHECK their Dockerfile declares ([#44](https://github.com/hackclub/orchard/issues/44)) ([4afc98b](https://github.com/hackclub/orchard/commit/4afc98b71eaf5e83ed2d4135c29c54cb43b00fde))


### Bug Fixes

* **frontend:** make the setup logo petals actually appear ([dd6e533](https://github.com/hackclub/orchard/commit/dd6e5333988b9e2c6f8d5a3fa6839ed7e2c28b42))
* **frontend:** show the project icon you set, on the tile you set it for ([#45](https://github.com/hackclub/orchard/issues/45)) ([93f873e](https://github.com/hackclub/orchard/commit/93f873e347594867772d9d8e3a48fe9452cd8615))
* **server:** make a deployment's secret env vars write-only and encrypted at rest ([d5f82d9](https://github.com/hackclub/orchard/commit/d5f82d99b07ddfabd8995fcf96c37ae8875c25fb))

## [1.26.1](https://github.com/hackclub/orchard/compare/frontend/v1.26.0...frontend/v1.26.1) (2026-09-11)


### Bug Fixes

* stop blaming capacity for every failed scheduling event ([97d8347](https://github.com/hackclub/orchard/commit/97d834719d323e7cad829af4e497d702e810f6f6))

## [1.26.0](https://github.com/hackclub/orchard/compare/frontend/v1.25.0...frontend/v1.26.0) (2026-09-11)


### Features

* check dns for every hostname and configure cloudflare tunnel routes ([00be104](https://github.com/hackclub/orchard/commit/00be1041de3e9e0910cf44d1812c5f0bb6354865))

## [1.25.0](https://github.com/hackclub/orchard/compare/frontend/v1.24.1...frontend/v1.25.0) (2026-09-11)


### Features

* auto-configure the mcp endpoint and an instance-wide public ip ([46c7bbc](https://github.com/hackclub/orchard/commit/46c7bbc9d9a439a664244f514228a3b974700b40))

## [1.24.1](https://github.com/hackclub/orchard/compare/frontend/v1.24.0...frontend/v1.24.1) (2026-09-10)


### Bug Fixes

* stop creating an empty project just for opening the deploy form ([f2e03f1](https://github.com/hackclub/orchard/commit/f2e03f1fafb658c87f6a13cf80eff57451195ec6))

## [1.24.0](https://github.com/hackclub/orchard/compare/frontend/v1.23.0...frontend/v1.24.0) (2026-09-09)


### Features

* configure object storage, email, domains and wildcard tls from the admin panel ([a1f4e02](https://github.com/hackclub/orchard/commit/a1f4e023fef2fd988e5197730091b89149fdb44a))

## [1.23.0](https://github.com/hackclub/orchard/compare/frontend/v1.22.1...frontend/v1.23.0) (2026-09-09)


### Features

* make the admin panel usable on self-hosted instances ([ba8ec59](https://github.com/hackclub/orchard/commit/ba8ec591e2a7ac041d71df946d7aed0ab4892cc4))
* rebuild the first-run setup flow ([b0d3930](https://github.com/hackclub/orchard/commit/b0d3930c7937845cdde9d74b602baa86d31d9260))

## [1.22.1](https://github.com/hackclub/orchard/compare/frontend/v1.22.0...frontend/v1.22.1) (2026-09-07)


### Bug Fixes

* ensure the organization on every claim path ([0789188](https://github.com/hackclub/orchard/commit/0789188534d409e1a3725fef8a1fb96d9e04d2ca))

## [1.22.0](https://github.com/hackclub/orchard/compare/frontend/v1.21.1...frontend/v1.22.0) (2026-09-07)


### Features

* blocking first-run setup gate ([c1dca7d](https://github.com/hackclub/orchard/commit/c1dca7db0388b1cfeda69499e9562ed69824d0d7))
* instance setup checklist in the admin area ([a80146e](https://github.com/hackclub/orchard/commit/a80146ee5541e34c0e9ec3e9171c2bc8d76d986d))


### Bug Fixes

* hold release notes until onboarding is done ([1a33f8c](https://github.com/hackclub/orchard/commit/1a33f8c82a6f72c9b293749ec86b996a8d5d5d1b))
* send a freshly claimed instance into the setup flow ([1cae1b4](https://github.com/hackclub/orchard/commit/1cae1b40c5991979430ebbdd3bbce28293406896))

## [1.21.1](https://github.com/hackclub/orchard/compare/frontend/v1.21.0...frontend/v1.21.1) (2026-09-05)


### Bug Fixes

* let the claim page load when signed out ([1ee2f07](https://github.com/hackclub/orchard/commit/1ee2f07570bc0647343cd30451674b8557a7299b))

## [1.21.0](https://github.com/hackclub/orchard/compare/frontend/v1.20.1...frontend/v1.21.0) (2026-09-05)


### Features

* claim an instance without email and sign in from the claim link ([b260bb6](https://github.com/hackclub/orchard/commit/b260bb6c55aa8fcfb2fecef3134525a2932af871))

## [1.20.1](https://github.com/hackclub/orchard/compare/frontend/v1.20.0...frontend/v1.20.1) (2026-09-04)


### Bug Fixes

* derive platform domains from config instead of hardcoding them ([ad585dd](https://github.com/hackclub/orchard/commit/ad585dd681bd5d796a88bc72e9f8f397e44ef803))

## [1.20.0](https://github.com/hackclub/orchard/compare/frontend/v1.19.0...frontend/v1.20.0) (2026-09-04)


### Features

* per-app pod disruption budget in deploy behavior ([e145faa](https://github.com/hackclub/orchard/commit/e145faaa7816b61c2a48a0184fd4d95788921778))


### Bug Fixes

* use the ui button in the disruption budget card ([fa54760](https://github.com/hackclub/orchard/commit/fa54760ac40a585da5376cc86597d091ce07d96d))

## [1.19.0](https://github.com/hackclub/orchard/compare/frontend/v1.18.0...frontend/v1.19.0) (2026-09-04)


### Features

* warn when auto-deploy is enabled but not connected ([e4453d3](https://github.com/hackclub/orchard/commit/e4453d3f279dc5b29ca562ea0eeff5d95a91422a))

## [1.18.0](https://github.com/hackclub/orchard/compare/frontend/v1.17.2...frontend/v1.18.0) (2026-09-03)


### Features

* deploy templates from a github repo and add the nephthys template ([6716e15](https://github.com/hackclub/orchard/commit/6716e15cab546aea6ae30d8b8b71f91d4e21c216))
* move a project to another organization ([e878cc4](https://github.com/hackclub/orchard/commit/e878cc4a065ab03d9d976db7d5373537283a2660))
* switch a deployment between railpack and dockerfile builds ([c179afb](https://github.com/hackclub/orchard/commit/c179afbaf6a6fd0f26c7ef6f7010a0e61d958266))


### Bug Fixes

* stop database detail page blanking on background refetch ([60c5e49](https://github.com/hackclub/orchard/commit/60c5e495161b0b37f85576e854d204046808a52b))

## [1.17.2](https://github.com/hackclub/orchard/compare/frontend/v1.17.1...frontend/v1.17.2) (2026-09-03)


### Bug Fixes

* create deployments, databases and compose stacks in the selected environment ([166af35](https://github.com/hackclub/orchard/commit/166af35a79104df14617d19819c29727dccca700))
* **frontend:** hide new project option from org guests ([ee387a9](https://github.com/hackclub/orchard/commit/ee387a9cdac72b25df80ed0e03ffa83d426faae8))

## [1.17.1](https://github.com/hackclub/orchard/compare/frontend/v1.17.0...frontend/v1.17.1) (2026-09-02)


### Bug Fixes

* **frontend:** show queued and superseded deploys in the deploys list ([428ea73](https://github.com/hackclub/orchard/commit/428ea7319c1df73a2e62f2254a5aaf33821624bd))

## [1.17.0](https://github.com/hackclub/orchard/compare/frontend/v1.16.1...frontend/v1.17.0) (2026-09-01)


### Features

* watch paths for github auto-deploy ([06b1e44](https://github.com/hackclub/orchard/commit/06b1e4426655bb2c40ea32c7a2a6b33641f2b862))


### Bug Fixes

* sanitize agent markdown before rendering it ([c7ff93d](https://github.com/hackclub/orchard/commit/c7ff93dfbcebf3fc4522c4871bbb01bd07d2bf2b))

## [1.16.1](https://github.com/hackclub/orchard/compare/frontend/v1.16.0...frontend/v1.16.1) (2026-09-01)


### Bug Fixes

* dont fire icon animations below the full motion tier ([#2](https://github.com/hackclub/orchard/issues/2)) ([0adb5d6](https://github.com/hackclub/orchard/commit/0adb5d600d377c97756a4e0009720b462306feac))

## [1.16.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.15.0...frontend/v1.16.0) (2026-08-28)


### Features

* rebuild the usage page around what you have left to spend ([e8c040d](https://github.com/LeafdTK/leaf/commit/e8c040d4b6573104bea14ccfb34a517690cf78b1))
* transfer project ownership by request and accept ([36bf9a7](https://github.com/LeafdTK/leaf/commit/36bf9a761fd7ae0e4df84e29fe6e11ac09a70e37))


### Bug Fixes

* drop the deleted project from the overview cache before leaving the page ([7b46f64](https://github.com/LeafdTK/leaf/commit/7b46f6408011e9aa16293e53384e2126271cdcb1))
* move the command line entry into the sidebar menu that renders ([2defda8](https://github.com/LeafdTK/leaf/commit/2defda8d5110241e60fe28bd9740ad345de4b7bc))
* share one cluster snapshot instead of four full pod lists ([3e3bdc8](https://github.com/LeafdTK/leaf/commit/3e3bdc8d7fda779e897d2bea7e80f4eac21aa6e1))

## [1.15.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.14.0...frontend/v1.15.0) (2026-08-27)


### Features

* database health is informer-driven with crash alerts and post-mortem logs ([06fc147](https://github.com/LeafdTK/leaf/commit/06fc147d20cf8a0a203ca3dbf11e8c665690bac7))
* next steps checklist on the app overview ([b6566b8](https://github.com/LeafdTK/leaf/commit/b6566b8addff2a5b66285216b59788be28bc54c0))
* per-app image pull policy so restart can re-pull a moving tag ([3253561](https://github.com/LeafdTK/leaf/commit/3253561ac68c450d345a38656f23ea4da55fd1e1))
* pull policy follows the image tag unless you pin it ([e5fb253](https://github.com/LeafdTK/leaf/commit/e5fb2532139cf419cf63075060b4872e768537c9))
* surface kubernetes pod events and fix stale ui after saves ([5a2a9da](https://github.com/LeafdTK/leaf/commit/5a2a9da9bff50f80fd6cb029dd6e6d0706677a7d))
* surface the orchard cli inside the dashboard ([d302283](https://github.com/LeafdTK/leaf/commit/d302283633ae8b7370bf3e5948de78a092839cd2))


### Bug Fixes

* size shared_buffers and backup compression from the memory limit ([95d1c77](https://github.com/LeafdTK/leaf/commit/95d1c77041e3d400720bbf1986ef4c661762bd75))

## [1.14.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.13.0...frontend/v1.14.0) (2026-08-25)


### Features

* dns-verified org domains, tenant-scoped sso sessions, sso off by default ([61eeaa7](https://github.com/LeafdTK/leaf/commit/61eeaa7716bad680433f7fdc93d1f7f87506b796))

## [1.13.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.12.0...frontend/v1.13.0) (2026-08-24)


### Features

* multi-provider sso with org login pages and per-org admin controls ([00cc117](https://github.com/LeafdTK/leaf/commit/00cc1172b6cbf07c896f9dfe641b997f08686e07))


### Bug Fixes

* style the mcp and cli consent pages against the design system ([153103c](https://github.com/LeafdTK/leaf/commit/153103c3f514c3d81d8ac330bc509db081ed82c4))

## [1.12.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.11.0...frontend/v1.12.0) (2026-08-24)


### Features

* show the internal cluster address under every port ([7f77da8](https://github.com/LeafdTK/leaf/commit/7f77da80f41be677ec7acdcfc361ffcfc0542c62))

## [1.11.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.10.0...frontend/v1.11.0) (2026-08-24)


### Features

* 191 mascots plus hue variations so avatars stop colliding ([4eb64ea](https://github.com/LeafdTK/leaf/commit/4eb64ea5a8958a9f9b06c66cd4bcd5afbb20584f))


### Bug Fixes

* call them read replicas, not standbys ([168256f](https://github.com/LeafdTK/leaf/commit/168256fdf83841997f501fb1cc9af39ccf44d1bd))

## [1.10.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.9.0...frontend/v1.10.0) (2026-08-24)


### Features

* everyone gets a mascot for a default profile picture ([73eaa67](https://github.com/LeafdTK/leaf/commit/73eaa6753645611a2c18a220110d40537252dbfd))
* managed databases can run standby replicas ([f0c0ab3](https://github.com/LeafdTK/leaf/commit/f0c0ab3c2e425fe59605c71a9b34c9a6621bec5a))

## [1.9.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.8.0...frontend/v1.9.0) (2026-08-20)


### Features

* a fresh instance mints a setup token to claim superadmin ([a3742b9](https://github.com/LeafdTK/leaf/commit/a3742b98ae987937ffa4fef7061c651f6b351757))
* github app is created through the manifest flow instead of six pasted values ([a81f05c](https://github.com/LeafdTK/leaf/commit/a81f05c6eeaa5a81b410d3a7682f2c09e1023170))

## [1.8.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.7.1...frontend/v1.8.0) (2026-08-18)


### Features

* command-k finds every app and database a person built ([607324f](https://github.com/LeafdTK/leaf/commit/607324f4b48a258eb9494179795cd937d4b77ae9))


### Bug Fixes

* a running pod waiting on its health check said scheduled ([dbb5085](https://github.com/LeafdTK/leaf/commit/dbb508525e4dc847adfd54439a22edd13deef449))

## [1.7.1](https://github.com/LeafdTK/leaf/compare/frontend/v1.7.0...frontend/v1.7.1) (2026-08-16)


### Bug Fixes

* app settings keep the previous app's values when switching mid-build ([64eeb32](https://github.com/LeafdTK/leaf/commit/64eeb324d7c5432bb9115c7fc8794e1ae3dee525))
* app settings left blank when the page opens during a build ([b09cf5a](https://github.com/LeafdTK/leaf/commit/b09cf5a40d0cb8b3b9e52f1dba263e95208b0a13))

## [1.7.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.6.0...frontend/v1.7.0) (2026-08-15)


### Features

* notification channels can belong to one app instead of the whole org ([0ce6747](https://github.com/LeafdTK/leaf/commit/0ce6747bf35e020a73e5e4a77bb9781172349df1))

## [1.6.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.5.1...frontend/v1.6.0) (2026-08-14)


### Features

* public paths skip the domain auth wall ([6b5283b](https://github.com/LeafdTK/leaf/commit/6b5283b24dcd766551a0162576e7e88224490ad6))


### Bug Fixes

* marking an env var secret needs tenant secrets rbac ([e6cb59b](https://github.com/LeafdTK/leaf/commit/e6cb59b315ecaa95a923d6631042b7671f6274cc))

## [1.5.1](https://github.com/LeafdTK/leaf/compare/frontend/v1.5.0...frontend/v1.5.1) (2026-08-12)


### Bug Fixes

* relative timestamps tick in realtime ([7f3859b](https://github.com/LeafdTK/leaf/commit/7f3859b15d5a84073ea62e53f68778b839d7c27d))

## [1.5.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.4.1...frontend/v1.5.0) (2026-08-12)


### Features

* reads served from the postgres mirror with live escape hatches ([a2b60b5](https://github.com/LeafdTK/leaf/commit/a2b60b5878933a8c19a5e3bd34b25e8f834c200d))
* retrying apply queue takes kubernetes writes out of the request path ([6860c1b](https://github.com/LeafdTK/leaf/commit/6860c1b275dffc5776e90d35a55fec6e044af8c4))

## [1.4.1](https://github.com/LeafdTK/leaf/compare/frontend/v1.4.0...frontend/v1.4.1) (2026-08-08)


### Bug Fixes

* node pool selector inputs collapsed to zero width in flex rows ([058179d](https://github.com/LeafdTK/leaf/commit/058179d1e1b204ab55458f2d35fc3326098d288e))

## [1.4.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.3.0...frontend/v1.4.0) (2026-08-08)


### Features

* node pools, taints, and workflow affinity scheduling ([a96caf3](https://github.com/LeafdTK/leaf/commit/a96caf3b8b1d7aa3d7d7116b8361cf2628dc3b83))

## [1.3.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.2.1...frontend/v1.3.0) (2026-08-08)


### Features

* apply apple design polish to icons, cmd+k, and sidebar ([a1d0e8d](https://github.com/LeafdTK/leaf/commit/a1d0e8daadf97c90a5cbc8e21f592d9d2f35e5fd))


### Bug Fixes

* allow fractional cpu and memory in the resource picker ([63ef2d6](https://github.com/LeafdTK/leaf/commit/63ef2d6f328c6d463034837fd23539f62f458158))
* never ship wal without a backup schedule behind it ([a74fe22](https://github.com/LeafdTK/leaf/commit/a74fe22d85d3438bc06f6d92970b0f76b37847cb))

## [1.2.1](https://github.com/LeafdTK/leaf/compare/frontend/v1.2.0...frontend/v1.2.1) (2026-08-06)


### Bug Fixes

* sandbox boot progress, optimistic actions, terminal tabs, and layout polish ([0820116](https://github.com/LeafdTK/leaf/commit/0820116267467cc07a1e14bb1980bcf1f3b007d4))

## [1.2.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.1.0...frontend/v1.2.0) (2026-08-05)


### Features

* scope sandboxes to organizations with role based access ([7ae69e6](https://github.com/LeafdTK/leaf/commit/7ae69e67cbbf8b5d708b6e1a04f042d55975fabe))

## [1.1.0](https://github.com/LeafdTK/leaf/compare/frontend/v1.0.0...frontend/v1.1.0) (2026-08-05)


### Features

* bootstrap sandboxes from stock debian with setup scripts ([05a266a](https://github.com/LeafdTK/leaf/commit/05a266a1bbfbb66bebfc6204e5088306112d898b))
* conductor style workspace and multi repo sandboxes ([96d1dd4](https://github.com/LeafdTK/leaf/commit/96d1dd49925225dc902afb0332cbdde973a6fbd5))
* enable sandboxes by default in dev ([25b367f](https://github.com/LeafdTK/leaf/commit/25b367fd8872f89ee2ec6e858b5a40a5b44d526b))
* file explorer, git panel, and code editor in sandbox workspace ([b6086ab](https://github.com/LeafdTK/leaf/commit/b6086ab5fb6acc38393cb701a4e4b5b8c8cd3cf8))
* full git operations for sandbox workspace ([c7f2b75](https://github.com/LeafdTK/leaf/commit/c7f2b754822fe2f46660823ae482a39c7c95d095))
* greenhouse ai sandboxes ([31e2325](https://github.com/LeafdTK/leaf/commit/31e23252b882f05daba9740df85bc621c8c93002))
* ide style cloud code workspace with live git changes ([0126efa](https://github.com/LeafdTK/leaf/commit/0126efa1eab06f9b5509912afc45725a6f68b967))
* live terminal panel in sandbox workspace ([dabb0e2](https://github.com/LeafdTK/leaf/commit/dabb0e23fad62aa5fe11783b9ecafc2ef9730255))
* opencode serve harness with proxy and native chat sessions ([e520d80](https://github.com/LeafdTK/leaf/commit/e520d80bf85c3c830b4b1653745f5d9f01334c6e))
* orchard mcp by default plus git and file endpoints ([9396499](https://github.com/LeafdTK/leaf/commit/93964994070821a51e61e6e7674b9ef87befbb71))
* sandbox cards, ssh identities, and cloud code chat ([e09fa8e](https://github.com/LeafdTK/leaf/commit/e09fa8ea3ae7d18ab405f53e0f1e80f38405901c))
* sandbox conversations with disk backed history and markdown transcript ([1032977](https://github.com/LeafdTK/leaf/commit/10329772860dbc5d9f5da9d7b11243bcb0c7a622))
* sandbox terminal websocket over pod exec ([5ae3a2c](https://github.com/LeafdTK/leaf/commit/5ae3a2cdbfbe6458616dd8beb873feeede2d67b1))


### Bug Fixes

* argv chat prompt and gate greenhouse behind posthog flag ([3fc34d5](https://github.com/LeafdTK/leaf/commit/3fc34d596aa51af7742370f8c3f215514355bd53))
* surface sandbox k8s errors and show status message in list ([a31e74e](https://github.com/LeafdTK/leaf/commit/a31e74e2aea830f0824a86518ace9505ce98289c))

## [1.0.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.32.1...frontend/v1.0.0) (2026-08-04)


### ⚠ BREAKING CHANGES

* ui version 2.0 ([#150](https://github.com/LeafdTK/leaf/issues/150))

### Features

* ui version 2.0 ([#150](https://github.com/LeafdTK/leaf/issues/150)) ([12878ec](https://github.com/LeafdTK/leaf/commit/12878ec3e5987942f20bebc64bea06a56a189857))

## [0.32.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.32.0...frontend/v0.32.1) (2026-07-29)


### Bug Fixes

* allow removing an org member who is the sole admin of a project ([3497ad6](https://github.com/LeafdTK/leaf/commit/3497ad6d30028378d92df0c0bcefb8988f4cefed))

## [0.32.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.31.0...frontend/v0.32.0) (2026-07-28)


### Features

* **frontend:** add a direct link option to the repo account picker ([8344f75](https://github.com/LeafdTK/leaf/commit/8344f7552a84f867ad8bfe61692255ff6a0f21e1))
* **frontend:** auto-expand build settings for dockerfile and add a disclosure chevron ([366cf7e](https://github.com/LeafdTK/leaf/commit/366cf7e07d2414b72ac1d78a1010b60fc8a49729))
* **frontend:** surface that build settings override a repo railpack.json ([5f21011](https://github.com/LeafdTK/leaf/commit/5f21011b3a6163b57bc9b77df520155ada1aecb4))

## [0.31.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.30.0...frontend/v0.31.0) (2026-07-28)


### Features

* **frontend:** framework picker and build settings in the create flow ([bbd6791](https://github.com/LeafdTK/leaf/commit/bbd6791bcb994c217f0fd26277bc309d5e4d709a))


### Bug Fixes

* **frontend:** drop the favicon mesh wash from the build progress page ([8a52c89](https://github.com/LeafdTK/leaf/commit/8a52c894bbb99b34210a983f89fe2df980da54fe))
* **frontend:** show projects on the dashboard when they have no deployments ([6485beb](https://github.com/LeafdTK/leaf/commit/6485bebcc8648f80da543c8ff0bdb8557ae8e1ea))
* **ui:** revive dead global rules, invisible skeletons and nested dropdown scrolling ([e4380bc](https://github.com/LeafdTK/leaf/commit/e4380bc2d411dbea2bcd7ecbb1f9b749d918ce0f))

## [0.30.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.29.0...frontend/v0.30.0) (2026-07-22)


### Features

* auto-generated protected url on deployment create ([ad7b7d2](https://github.com/LeafdTK/leaf/commit/ad7b7d2a5be0319cef570e6b8fb7ddd80aeaefd9))
* create form notes auto deploy on branch pushes ([1dce9eb](https://github.com/LeafdTK/leaf/commit/1dce9ebd3a277e10923ff0e06e1727285e2c9af7))
* hero restored as fixed header, rail and content detached ([eed91d3](https://github.com/LeafdTK/leaf/commit/eed91d36a9fbb634fcb41ac83de823337e8dfc5c))
* live build log streaming over sse ([32e8b2f](https://github.com/LeafdTK/leaf/commit/32e8b2f4aadd4fbe66c61cbdea658ca4033a4cf5))
* one-shot github import endpoint and orchard import ([70398a2](https://github.com/LeafdTK/leaf/commit/70398a2efac3300e7400b951a7cca016ca351fc6))
* repo-first create form with detection summary ([d5db91c](https://github.com/LeafdTK/leaf/commit/d5db91cbd1de0666c8adfb679f359e1dc83820f8))
* runtime log streaming over sse and event-driven metrics refresh ([81dc35f](https://github.com/LeafdTK/leaf/commit/81dc35fc16953aba8a58d3a60f6e70899d33806c))
* settings without hero, tab pane scrolls internally ([fa2f690](https://github.com/LeafdTK/leaf/commit/fa2f69030966a81807f907614707282f8b1a149d))
* split repo selector into account and repo pickers ([15fe925](https://github.com/LeafdTK/leaf/commit/15fe9257c9515da60ef01ed5a72b99b5293ba97d))
* stepper and toggle rows for advanced section ([830aa62](https://github.com/LeafdTK/leaf/commit/830aa626c53f14ec86b6cc707401bb3123abbd32))
* swatch grid appearance tab, sticky hero and rail ([2b9d2bb](https://github.com/LeafdTK/leaf/commit/2b9d2bb8f79a057af95ca842f53b7b7d5f0962d2))
* ui togglerow component, sized owner row, tighter url copy ([3c07c9c](https://github.com/LeafdTK/leaf/commit/3c07c9cecd7bbf0e4c1f8e631ac6a680b7d582ce))
* unified user settings tabs, three new built-in themes ([efcee2f](https://github.com/LeafdTK/leaf/commit/efcee2ff7b81c0c41048052202bf71643895471e))
* zero-config repo detection endpoint and create form pre-fill ([53ebf72](https://github.com/LeafdTK/leaf/commit/53ebf72057e7b859b64526db9f569f084e4d34ee))


### Bug Fixes

* drop empty profile tab hint ([61616fb](https://github.com/LeafdTK/leaf/commit/61616fbd1f3927b06230e760a3fe5f148f2afbc0))
* equal heights for account and repo pickers ([d5ded5d](https://github.com/LeafdTK/leaf/commit/d5ded5da0ae177e002a8dc58352e7df60fd59539))
* resolve sub to uuid in project member filters, creamy card hover ([c71be35](https://github.com/LeafdTK/leaf/commit/c71be35e01850e73f5233eb0b66d1995cd756560))
* tidy source card, footer treatment for project name row ([b426f6e](https://github.com/LeafdTK/leaf/commit/b426f6e942067cd022d4689530391856b931bfb4))

## [0.29.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.28.0...frontend/v0.29.0) (2026-07-22)


### Features

* alert on failing wal archiving and missing backup schedules ([d9a2c3b](https://github.com/LeafdTK/leaf/commit/d9a2c3bdb824a5d82355319d84b89299899269ef))

## [0.28.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.27.0...frontend/v0.28.0) (2026-07-22)


### Features

* colors 1 darker ([d3bd882](https://github.com/LeafdTK/leaf/commit/d3bd882f58800e2b08a8089076e9fb0711e8a998))

## [0.27.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.26.0...frontend/v0.27.0) (2026-07-22)


### Features

* better contrast color scheme ([c0dfad1](https://github.com/LeafdTK/leaf/commit/c0dfad167a578c977e995fe7154f742b401e97f8))

## [0.26.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.25.1...frontend/v0.26.0) (2026-07-22)


### Features

* collapsible sidebar with spring width and label transitions ([192123d](https://github.com/LeafdTK/leaf/commit/192123d017abe2f84a89cfb37724cb41063bfe2d))
* landing style login page with smart passkey flow ([baffce5](https://github.com/LeafdTK/leaf/commit/baffce52db8900a5d38a1c40d010a82f2c67255f))


### Bug Fixes

* sidebar animations honor animation accessibility levels ([3678c72](https://github.com/LeafdTK/leaf/commit/3678c72da585db848842910d9e3cd0e76fb77b70))
* stable strip and section head layout during sidebar collapse ([1b662e7](https://github.com/LeafdTK/leaf/commit/1b662e7e9ae00aad98915568e2be080967a91e47))

## [0.25.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.25.0...frontend/v0.25.1) (2026-07-22)


### Bug Fixes

* hide hero bleed when mesh gradient is active ([5f6d18a](https://github.com/LeafdTK/leaf/commit/5f6d18a264b32d090ccf32f201b42c76fcee2205))
* project gradient bg continues under the sidebar ([61f42ed](https://github.com/LeafdTK/leaf/commit/61f42ed607611a9ebcc8929c3a01a7797785e2bb))

## [0.25.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.24.0...frontend/v0.25.0) (2026-07-21)


### Features

* **frontend:** prompt parked tabs to reload when a new version ships ([23d91ce](https://github.com/LeafdTK/leaf/commit/23d91ce07eebbbd33e328959b9203cda5776bfbd))

## [0.24.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.23.0...frontend/v0.24.0) (2026-07-21)


### Features

* database page adaptive polling fallback for sse ([dda9ba0](https://github.com/LeafdTK/leaf/commit/dda9ba0b5db1d8ddb6bc9ad61152264e85831f5a))
* database page engine hero and fused tab connection card ([69a39bf](https://github.com/LeafdTK/leaf/commit/69a39bfef035864cebe9c76778c66153031a39e3))
* database page underline tabs, divider stats and shared card primitives ([cd500e5](https://github.com/LeafdTK/leaf/commit/cd500e5144141a1e22c6d7a5ab6ccdadc9afe2bd))
* per query statistics tab from pg_stat_statements ([7654b99](https://github.com/LeafdTK/leaf/commit/7654b9977a4962b80d262cad754f8714e624211f))
* postgres version choice and database stop start restart ([8e8660a](https://github.com/LeafdTK/leaf/commit/8e8660a2a5366015c53ec47b248afb8ddc158d02))


### Bug Fixes

* confirm modal import on database page ([04f79dc](https://github.com/LeafdTK/leaf/commit/04f79dc34558e839244c9ff2cd3b9404b9fb9141))
* database page renders instantly, live stats load separately ([d7c90a7](https://github.com/LeafdTK/leaf/commit/d7c90a78d90115d5a8c15edca37b4e87d5ce4cdf))
* full page navigation after deploys so stale tabs keep working ([3de4f0d](https://github.com/LeafdTK/leaf/commit/3de4f0d59c78013d9e27ee42fa016a3adb6d0481))
* stale build reload guard only runs in production ([f26dc8c](https://github.com/LeafdTK/leaf/commit/f26dc8ccae4851be26612feee4b199e837d09f85))

## [0.23.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.22.1...frontend/v0.23.0) (2026-07-21)


### Features

* add signup_mode flag and de-hardcode asset, posthog and email hosts ([2b2bfb5](https://github.com/LeafdTK/leaf/commit/2b2bfb54bfeecedd47dc8b7e100e4a24b649cadc))
* generic oidc login provider and externalauthid rename ([d241af9](https://github.com/LeafdTK/leaf/commit/d241af93e8c50a06e7a08f31c5aa949ec9f10351))
* real env examples, dev compose stack, contributor docs and clerk cleanup ([e5b849b](https://github.com/LeafdTK/leaf/commit/e5b849b6fe08c181078af2209af0bde28524fd7f))
* self-hosting docs, k3d quickstart and chart tenant knobs ([9989f77](https://github.com/LeafdTK/leaf/commit/9989f772e518df2d468b1cc819810fd15c2a50da))

## [0.22.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.22.0...frontend/v0.22.1) (2026-07-20)


### Bug Fixes

* empty projects show on the apps page ([b070d6f](https://github.com/LeafdTK/leaf/commit/b070d6fb837795b22596ffa6d83af2b3b421872b))

## [0.22.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.21.1...frontend/v0.22.0) (2026-07-20)


### Features

* command deck sidebar with customizable nav ([3a426bf](https://github.com/LeafdTK/leaf/commit/3a426bf79e695a83a5e164b2c7ec5ea61c82c153))
* observe tab redesign, traces marked coming soon ([725a33c](https://github.com/LeafdTK/leaf/commit/725a33c870b9f436f2d4cc10cc8b97f47c233236))
* org settings shell with hero, grouped rail and overview grid ([b86ffe8](https://github.com/LeafdTK/leaf/commit/b86ffe8c119a47b88ab4c9df2325595ac13b1343))
* redesign user settings with identity hero and section rail ([25464b0](https://github.com/LeafdTK/leaf/commit/25464b0ca634aded2caf0428596a165fe755c22c))


### Bug Fixes

* deck panel uses raised surface tone ([edab8da](https://github.com/LeafdTK/leaf/commit/edab8da2e36b8d28dadf888eda01bc21a2be270b))
* deck sidebar panel tint on app bg, drop customize mode ([2f028c0](https://github.com/LeafdTK/leaf/commit/2f028c09a9bd3f0da43e2904baabb531821ca460))

## [0.21.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.21.0...frontend/v0.21.1) (2026-07-18)


### Bug Fixes

* hide org settings entry from non-admins ([c8c0250](https://github.com/LeafdTK/leaf/commit/c8c0250f2da931308425e6033975a841aabf497f))

## [0.21.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.20.0...frontend/v0.21.0) (2026-07-18)


### Features

* rename apps via display name, k8s name stays frozen ([898fd5e](https://github.com/LeafdTK/leaf/commit/898fd5e2746646eb2c744629db38987df6ac47ed))
* rename databases, compose stacks, template instances, environments and api tokens ([625ee58](https://github.com/LeafdTK/leaf/commit/625ee58d7657538e2127cd6a399221ab13c7a33b))


### Bug Fixes

* cmd+k search falls back to selected org outside org routes ([afa45e9](https://github.com/LeafdTK/leaf/commit/afa45e9ec8aec6f53cb6dbe06a30ac10d878927d))

## [0.20.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.19.1...frontend/v0.20.0) (2026-07-18)


### Features

* change github repo, branch and dockerfile of an app after creation ([c5b99da](https://github.com/LeafdTK/leaf/commit/c5b99da385ebe9d1f2951ddb71bd2322808be905))


### Bug Fixes

* friendly message when github is already linked elsewhere, and github-auth build failures now prompt to check repo access or reconnect (owner) ([f8e8402](https://github.com/LeafdTK/leaf/commit/f8e840288d264c6696d17b6050d50d63cf8584e3))

## [0.19.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.19.0...frontend/v0.19.1) (2026-07-18)


### Bug Fixes

* build queue widget froze the page, refetchinterval read reactive runs that its own effect wrote, breaking via q.state.data ([7658eae](https://github.com/LeafdTK/leaf/commit/7658eae44b5d07b1eaa782b9b110fce85462169b))

## [0.19.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.18.0...frontend/v0.19.0) (2026-07-18)


### Features

* auto-deploy queues the latest commit when a build is in progress instead of dropping it ([68f49a9](https://github.com/LeafdTK/leaf/commit/68f49a951e2fe6df47be4c332bb40a44e5c4dcb2))
* build queue rides the redis-streams sse bus with adaptive polling like the rest ([1a6c76b](https://github.com/LeafdTK/leaf/commit/1a6c76b161d293209d709d522294bfe99965f138))
* build queue view in Deploys tab with live run states, buildRunStatus badges, read API ([e102780](https://github.com/LeafdTK/leaf/commit/e1027802011392494f65913609794eb5d2e02f20))
* **frontend:** build widget is now draggable and collapsible with persisted position and state ([8c84c86](https://github.com/LeafdTK/leaf/commit/8c84c86b92f8649554ea498d826007c33cd68fb7))
* **frontend:** build widget snaps to the nearest corner on release with a spring glide ([9586cdb](https://github.com/LeafdTK/leaf/commit/9586cdb43d46c99b14303b31175f670a9a99110f))
* **frontend:** buildqueue=demo url param renders mock queue rows client-side ([5fddb96](https://github.com/LeafdTK/leaf/commit/5fddb96643a42cc860d12fc20b04a7360943aed9))
* **frontend:** deployment queue moves into the floating build widget, deploys tab is just deployments ([e7ff111](https://github.com/LeafdTK/leaf/commit/e7ff111eb673c02bc8dceb9e6d999cc200e1ea47))
* **frontend:** queue merges into the build widget as an up-next section, one card ([d6b5ddb](https://github.com/LeafdTK/leaf/commit/d6b5ddbb31b1428931aa0fdb4e4d430106f48481))
* **frontend:** quiet sidebar redesign, flat surfaces, section labels, guideline-clean active states ([20a2ba0](https://github.com/LeafdTK/leaf/commit/20a2ba0165f52f921aa25c719045da3e953fe68b))
* **frontend:** sidebar surfaces failing and pinned deployments with live status ([5b766ed](https://github.com/LeafdTK/leaf/commit/5b766edb22ab470e34c7793d11199e6b60425a3b))
* **frontend:** sidebar warmth, crimson wash actives and tinted org panel ([376e263](https://github.com/LeafdTK/leaf/commit/376e263d0e805fd07a88330c5fc55b11ce9fbc7a))


### Bug Fixes

* **frontend:** always mount build queue widget so demo mode shows without deployment id gate ([7d4043b](https://github.com/LeafdTK/leaf/commit/7d4043bf92a2b705c055714ca2aeb4f4da37f7bb))
* **frontend:** build queue TDZ crash, runs is now state read by refetchInterval ([5952643](https://github.com/LeafdTK/leaf/commit/5952643a59882e107b1da6c95723bbdff5daaa53))
* **frontend:** build widget anchors by its snapped corner so resize stays flush, queued commits link to github ([b2c3c1a](https://github.com/LeafdTK/leaf/commit/b2c3c1a6cb4a29a04c33d182709ba1896dc82c5c))
* **frontend:** near-critically damp springCollapse close so it doesnt overshoot the wrong way ([87a4dfd](https://github.com/LeafdTK/leaf/commit/87a4dfd91b0d09ea89915d7b6b30cc2817fa9d8b))
* **frontend:** realistic 40-char demo commit shas so github links are valid, gitignore local notes ([01c1a60](https://github.com/LeafdTK/leaf/commit/01c1a601330cc7a4237e82570d44cc34e7a49647))
* **frontend:** scope build widget progress bar transition to width so collapse doesnt stutter ([280a74d](https://github.com/LeafdTK/leaf/commit/280a74d74f3b7f54df39c5d08f167d3c4de7dbc6))

## [0.18.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.17.0...frontend/v0.18.0) (2026-07-17)


### Features

* **frontend:** grove composer redesign with type cards and scope chips, pill filter dropdowns ([8a72be6](https://github.com/LeafdTK/leaf/commit/8a72be67aeec156055a609dd37278ef334330ef1))
* grove becomes an issue tracker with numbers, priorities, triage statuses, image attachments and chat style replies ([1142e46](https://github.com/LeafdTK/leaf/commit/1142e461fe79f1b6231e3d071a66d910f563b758))
* grove delete for own posts and replies, superadmins delete anything ([2718719](https://github.com/LeafdTK/leaf/commit/271871957ee2739db164a1ac9ba63c5ec70e99f9))
* grove gated behind GROVE_ENABLED / PUBLIC_GROVE_ENABLED env flags ([a3f9f34](https://github.com/LeafdTK/leaf/commit/a3f9f34ac9966de7df769a74dbe8e90d06aa882f))
* grove scopes replace emoji categories, bugs and feature requests only ([6901477](https://github.com/LeafdTK/leaf/commit/6901477454598e9a6ab3c5ae0a34f358ecda5ecf))
* the grove, a community forum for bugs, ideas and showcase with votes, statuses and orchard pixel sprites ([178fb96](https://github.com/LeafdTK/leaf/commit/178fb96aff66a0159ff4719e8df42fd9126e3734))


### Bug Fixes

* drop dashboard scope, main platform covers it ([3ae9e45](https://github.com/LeafdTK/leaf/commit/3ae9e4574154b463998c701ef75fd67ad1e717b3))
* **frontend:** grove filter dropdowns actually render as pills ([0e71d3e](https://github.com/LeafdTK/leaf/commit/0e71d3efa676a968c7287854d8f305212f72696a))
* **frontend:** grove filters and admin controls on ui dropdown ([8ffe062](https://github.com/LeafdTK/leaf/commit/8ffe062006a1d1fe35b184f7124478fddb3ce679))
* volume attach failures now validated with real error messages, sizes and names normalized ([ba7fd9d](https://github.com/LeafdTK/leaf/commit/ba7fd9d0b88cf01cb278568364a71b6e4ab96fc9))

## [0.17.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.16.3...frontend/v0.17.0) (2026-07-16)


### Features

* **frontend:** collapsible project groups in compact dashboard view ([675e252](https://github.com/LeafdTK/leaf/commit/675e25294c60b4873b3bbb0ed585a77cbd8439f4))
* **frontend:** favicon clusters on compact group headers ([3362e7c](https://github.com/LeafdTK/leaf/commit/3362e7c169a3c32bdfd1fc57af5eba6b66f59d22))
* **frontend:** gradient swatch fallback for icon-less projects on cards ([15c0c84](https://github.com/LeafdTK/leaf/commit/15c0c84f7db0975c0a5ec7ec8eadaa7327649358))
* **frontend:** orchard palette pixel sprites with finer grid ([cd4033d](https://github.com/LeafdTK/leaf/commit/cd4033d286ee712a4ac01d29e53237f6831a7c08))
* **frontend:** pixel art identicons replace gradient swatches ([719f1d7](https://github.com/LeafdTK/leaf/commit/719f1d75c000d3b15cf663010812773275b9696e))


### Bug Fixes

* **frontend:** tighten compact group spacing ([9456f95](https://github.com/LeafdTK/leaf/commit/9456f95c004b3797bb7c541b903873abaeb8d85d))

## [0.16.3](https://github.com/LeafdTK/leaf/compare/frontend/v0.16.2...frontend/v0.16.3) (2026-07-16)


### Bug Fixes

* **frontend:** stable scrollbar gutters so popovers and page never shift width while scrolling ([b13c3be](https://github.com/LeafdTK/leaf/commit/b13c3bebd35874aaa7fbce29611380a668c5ac80))


### Performance Improvements

* **frontend:** pause mesh spin layers at rest, throttle card tilt retargeting, drop transform from btn transitions, composited dash-card hover shadow ([6ef7d26](https://github.com/LeafdTK/leaf/commit/6ef7d26de396a1873f7fe2ece08ec0e83f26099a))

## [0.16.2](https://github.com/LeafdTK/leaf/compare/frontend/v0.16.1...frontend/v0.16.2) (2026-07-16)


### Bug Fixes

* username validation names the offending characters, strips invisible chars, backend enforces format ([4672510](https://github.com/LeafdTK/leaf/commit/46725103073c652bfeed0af0324b3da09e3522a4))

## [0.16.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.16.0...frontend/v0.16.1) (2026-07-15)


### Bug Fixes

* **frontend:** accept ?tab=advanced deep link alias ([985b76f](https://github.com/LeafdTK/leaf/commit/985b76f2b7b786959414b061a1a569e8054905c8))
* **frontend:** compact rows get per-project new button, card menu speaks hub vocabulary (github repo, docker image, database, templates) ([76c8d4c](https://github.com/LeafdTK/leaf/commit/76c8d4c69474c9ee4a244a478c670410e0af8b0f))
* **frontend:** defuse destructive-action styling, tooltips on icon-only actions, prod env badge no longer red ([7de037a](https://github.com/LeafdTK/leaf/commit/7de037a45d36303d61efc34bb897743bfbe5e3bb))
* **frontend:** deployment tabs deadlocked under rapid switching, url is now single source of truth via controlled melt value ([c8e58c7](https://github.com/LeafdTK/leaf/commit/c8e58c7deaa5365a34c2dd7a5075d252eb0e268e))
* **frontend:** env var row actions visible at rest, secret toggle on status tokens ([b473a48](https://github.com/LeafdTK/leaf/commit/b473a485c31246639199a72eba1c32d367d8da82))
* **frontend:** repo picker surfaces github errors, offers explicit use-typed-repo row, autofocuses search, autofills app name ([77bfb62](https://github.com/LeafdTK/leaf/commit/77bfb620efc09ee134514aec2209cdd0aff090bc))
* **frontend:** route github-link param cleanup through the router instead of raw history.replaceState ([3607ccd](https://github.com/LeafdTK/leaf/commit/3607ccd1c632f52b2b652b0f5b7fcd11927d0a02))
* **frontend:** template deploy suggests free subdomain, drops double project label and alarm top bar ([ad5a3b5](https://github.com/LeafdTK/leaf/commit/ad5a3b53b1c6dd35141dfb819d389c164c371e18))

## [0.16.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.15.0...frontend/v0.16.0) (2026-07-15)


### Features

* encrypt shared-var secrets at rest, size limits, write-only UI ([d812836](https://github.com/LeafdTK/leaf/commit/d812836479bca60b9637769043963ec6d265cd23))
* **frontend:** contrast, text size, and reduce transparency accessibility settings ([f0b17a4](https://github.com/LeafdTK/leaf/commit/f0b17a458d3d5a50dbfe4f82295d233ea8faba5c))
* **frontend:** dashboard density modes (compact/normal/expanded), animation level + accessibility settings, retire /projects page ([ec61d4b](https://github.com/LeafdTK/leaf/commit/ec61d4bb82df4669817ee6468811309ccb22b42b))
* **frontend:** deployment tab URL sync (?tab=), drop dead tab descriptions ([6d16c78](https://github.com/LeafdTK/leaf/commit/6d16c78ad2a73739905c308b1f23d86b7e0f33ba))
* **frontend:** high contrast mode outlines cards, rows, and controls ([97f810c](https://github.com/LeafdTK/leaf/commit/97f810c770fcb0a92c58ac7622b95feb6f632913))
* **frontend:** merge Metrics into Observe as default sub-view, ?view= deep links, clickable overview stat cards ([d1742ae](https://github.com/LeafdTK/leaf/commit/d1742ae96466cfc43aff8603404e64ae8e8f6bd7))
* **frontend:** pod detail rebuilt on PageHeader + LogViewer, de-orphaned via pod row links ([b313712](https://github.com/LeafdTK/leaf/commit/b31371223b43570dab6ed53e056976e11fde117a))
* **frontend:** semantic token layer + unified status module (StatusDot/StatusBadge) ([f7b1621](https://github.com/LeafdTK/leaf/commit/f7b162113ffc471cd11dbfad14bd0268dc95eeca))
* **frontend:** status-led build progress page with ambient mesh gradient, surface buildError ([90b6ab1](https://github.com/LeafdTK/leaf/commit/90b6ab10e5c66534da86f5f3d72be279e6201c34))
* **frontend:** ui/LogViewer + PodLogSource, overview console sheds 15 props from orchestrator ([fbefbd0](https://github.com/LeafdTK/leaf/commit/fbefbd04a7e6f8c9fe514b54fca1b13307f49d20))
* **frontend:** ui/Table primitive, /projects becomes management table with gradient identity swatches ([3b0225a](https://github.com/LeafdTK/leaf/commit/3b0225af29872ce6bda5c6b4af448b43d92836b5))
* project environments — namespace-isolated envs with shared + secret variables ([cfab235](https://github.com/LeafdTK/leaf/commit/cfab2358dbc6baebf5cfebc2f1c58b8538c79c8a))


### Bug Fixes

* **frontend:** animation setting now gates css keyframes + local motion copies (menus, quick search, hero, alerts, sidebar), compact rows get favicons, density switch collapses cards ([73a5413](https://github.com/LeafdTK/leaf/commit/73a54138a61c864d1a619a884ee6e8ee5ebdc2aa))
* **frontend:** deep-link tab boot crash (flag store TDZ), untracked tab/url sync effects, layout init never strands the boot spinner ([b895423](https://github.com/LeafdTK/leaf/commit/b89542379846e53e159d1f912c39e4d1f0d2ea61))
* **frontend:** gate remaining animations behind the setting (header collapse, project tabs, gated svelte transition wrappers, skeleton/orb/job pulse keyframes) ([b2f3487](https://github.com/LeafdTK/leaf/commit/b2f3487a5e81ae404c09c20f46f684805f7b6d4c))
* **frontend:** two density modes only, gate accordion body springs behind animation setting ([14aac86](https://github.com/LeafdTK/leaf/commit/14aac8663b93dfa09977b3c1ea5052e86ae28463))
* **server:** scrub ingress/db credential leaks, keep untouched secrets on shared-vars PUT, pod logs since params, per-PAT throttle, mcp validate_dns projectId ([eb7a3af](https://github.com/LeafdTK/leaf/commit/eb7a3af7bbd6aab3ddad6a1659b0ab719285ef36))

## [0.15.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.14.0...frontend/v0.15.0) (2026-07-09)


### Features

* orchard jobs — scheduled multi-step pipelines on kubernetes ([#93](https://github.com/LeafdTK/leaf/issues/93)) ([721f190](https://github.com/LeafdTK/leaf/commit/721f190dfada0e2777e47c9b0f3d04bd1ba87535))

## [0.14.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.13.1...frontend/v0.14.0) (2026-07-09)


### Features

* redesign notification channels UI with type tiles and event chips ([6995b2c](https://github.com/LeafdTK/leaf/commit/6995b2cd1d0cb5975d8203d2f9a251e4713ff5f9))

## [0.13.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.13.0...frontend/v0.13.1) (2026-07-08)


### Bug Fixes

* surface real error when scaling fails ([bfb963b](https://github.com/LeafdTK/leaf/commit/bfb963bb820b12f5b1bc71a652a27b3e669a9560))

## [0.13.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.12.0...frontend/v0.13.0) (2026-07-08)


### Features

* org notification channels for deploy, crash, and backup events ([ff906f1](https://github.com/LeafdTK/leaf/commit/ff906f10e4cb3041dc97094082fe11b7f595e2cc))

## [0.12.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.11.2...frontend/v0.12.0) (2026-07-07)


### Features

* make warm cache a superadmin only setting ([6793747](https://github.com/LeafdTK/leaf/commit/6793747d4167d6c605267e4a4ea064acbc65f51f))

## [0.11.2](https://github.com/LeafdTK/leaf/compare/frontend/v0.11.1...frontend/v0.11.2) (2026-07-07)


### Bug Fixes

* stop overview cards replaying expand/stagger animations on refetch ([4e52809](https://github.com/LeafdTK/leaf/commit/4e5280910a08a5af582df7f143854860218ba6bf))

## [0.11.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.11.0...frontend/v0.11.1) (2026-07-06)


### Bug Fixes

* mcp docs used invalid type url in claude code config ([08b3730](https://github.com/LeafdTK/leaf/commit/08b37307dc3771309ab275c1a20459767344996e))

## [0.11.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.10.0...frontend/v0.11.0) (2026-07-06)


### Features

* simplify protected deployment auth page ([bd76a86](https://github.com/LeafdTK/leaf/commit/bd76a86968fb59eb7eb6c72f282a215d0ad7ab34))


### Bug Fixes

* let anonymous visitors reach the protection auth page ([bbc6b76](https://github.com/LeafdTK/leaf/commit/bbc6b76d080bc466c18f7f1370ae81349ac87276))

## [0.10.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.9.0...frontend/v0.10.0) (2026-07-06)


### Features

* push live deployment metrics over sse, relax frontend polling ([95c53fb](https://github.com/LeafdTK/leaf/commit/95c53fbd88f65e6342c966862ae5418c3528f596))
* redesign the whole frontend on shared primitives ([d6ca434](https://github.com/LeafdTK/leaf/commit/d6ca434e516350052a36348af8d421c607e476e4))
* shared ui primitives (button, menu, modal, tabs, field, alert & co) ([4a506fb](https://github.com/LeafdTK/leaf/commit/4a506fb0c893812ca64d915b891f6fca3c8d4d69))


### Bug Fixes

* redirect expired sessions to login instead of dead deep links ([0d6ea7c](https://github.com/LeafdTK/leaf/commit/0d6ea7c2eeff2aeca0f85440eee3d39d30f83a28))

## [0.9.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.8.0...frontend/v0.9.0) (2026-07-02)


### Features

* informer-driven pod events on redis streams, OOM surfacing, killed-container logs ([#79](https://github.com/LeafdTK/leaf/issues/79)) ([2ba9309](https://github.com/LeafdTK/leaf/commit/2ba930913a6b3d4eaa8fe879081c66c24b114f85))

## [0.8.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.7.1...frontend/v0.8.0) (2026-06-30)


### Features

* terminal-style colored logs with grouping, scroll pagination, server-side search, sentry-style errors ([9564844](https://github.com/LeafdTK/leaf/commit/95648442a08a5b209d0809e81d29bf0e33c0c81e))


### Bug Fixes

* **frontend:** rename deployment/build UI labels to apps/deployments ([c3c1be9](https://github.com/LeafdTK/leaf/commit/c3c1be94a6ccd56c80d1225f8b6b6d90fb4b4258))

## [0.7.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.7.0...frontend/v0.7.1) (2026-06-29)


### Bug Fixes

* restore observe logs + http metrics after haproxy ingress switch ([47eda41](https://github.com/LeafdTK/leaf/commit/47eda417516a0d448de07eaa5d28fec3c99e260f))

## [0.7.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.6.0...frontend/v0.7.0) (2026-06-29)


### Features

* reliable live updates (redis streams bus, k8s pod informer, crash-loop surfacing) ([#72](https://github.com/LeafdTK/leaf/issues/72)) ([a710ece](https://github.com/LeafdTK/leaf/commit/a710ece69334fcfdfeee4ea5208954307865aec1))


### Bug Fixes

* make build-status SSE updates live and prompt reload on disconnect ([6a229dc](https://github.com/LeafdTK/leaf/commit/6a229dcb9b238d58fa049cedbf1c27c14ab473e2))

## [0.6.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.5.0...frontend/v0.6.0) (2026-06-28)


### Features

* accurate build phases (scheduling builder) and skip pod-ready wait on deploy ([#69](https://github.com/LeafdTK/leaf/issues/69)) ([5eabbe9](https://github.com/LeafdTK/leaf/commit/5eabbe9d569439e54376a5b60bed43b1d4c6e147))

## [0.5.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.4.5...frontend/v0.5.0) (2026-06-28)


### Features

* surface registry push as its own build step with live pusher logs ([#67](https://github.com/LeafdTK/leaf/issues/67)) ([0015ef8](https://github.com/LeafdTK/leaf/commit/0015ef88537cb9fd7849d57387f3995f2e2ee19b))

## [0.4.5](https://github.com/LeafdTK/leaf/compare/frontend/v0.4.4...frontend/v0.4.5) (2026-06-25)


### Bug Fixes

* ignore tsbuildinfo and .DS_Store ([bde19ad](https://github.com/LeafdTK/leaf/commit/bde19ada980e03ffe0c81d6feb08d40d06caae2f))

## [0.4.4](https://github.com/LeafdTK/leaf/compare/frontend/v0.4.3...frontend/v0.4.4) (2026-06-23)


### Bug Fixes

* forward newlyCreatedToken through DeploysTab to webhook banner ([#59](https://github.com/LeafdTK/leaf/issues/59)) ([0851ac9](https://github.com/LeafdTK/leaf/commit/0851ac9d6e5026dac9392c3cdad12e68e9f527b6))

## [0.4.3](https://github.com/LeafdTK/leaf/compare/frontend/v0.4.2...frontend/v0.4.3) (2026-06-23)


### Bug Fixes

* show webhook token banner on create ([#57](https://github.com/LeafdTK/leaf/issues/57)) ([e0d33f4](https://github.com/LeafdTK/leaf/commit/e0d33f4b5790cc1f31960378a7982de395b1e349))

## [0.4.2](https://github.com/LeafdTK/leaf/compare/frontend/v0.4.1...frontend/v0.4.2) (2026-06-23)


### Bug Fixes

* align build steps with frontend, fix NaN total duration from __jobName ([0ad95f9](https://github.com/LeafdTK/leaf/commit/0ad95f9fee2398e42617a827144738b3610d3839))


### Performance Improvements

* SSE-first polling, emit build step events, skip cache export for sidecar push ([4779a49](https://github.com/LeafdTK/leaf/commit/4779a4907b8d17920e36b6785c8a8061d6173346))

## [0.4.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.4.0...frontend/v0.4.1) (2026-06-20)


### Bug Fixes

* protection proxy security + restyle to match platform ([#48](https://github.com/LeafdTK/leaf/issues/48)) ([018cf71](https://github.com/LeafdTK/leaf/commit/018cf71fa58195c2fb72e2ba4f0c3e645a2257be))

## [0.4.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.3.1...frontend/v0.4.0) (2026-06-20)


### Features

* add deployment protection (password + orchard sign-in) ([#40](https://github.com/LeafdTK/leaf/issues/40)) ([a44e598](https://github.com/LeafdTK/leaf/commit/a44e598182c7dd64307b6983007cb7a5a75af0ff))

## [0.3.1](https://github.com/LeafdTK/leaf/compare/frontend/v0.3.0...frontend/v0.3.1) (2026-06-16)


### Bug Fixes

* observability dashboard uptime, HTTP stats, and multi-container logs ([#26](https://github.com/LeafdTK/leaf/issues/26)) ([1c7c18a](https://github.com/LeafdTK/leaf/commit/1c7c18afc9998ef4ea8ad0ddbecbdcac3d9b1948))

## [0.3.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.2.0...frontend/v0.3.0) (2026-06-16)


### Features

* observability dashboard with runtime detection and error tracking ([#24](https://github.com/LeafdTK/leaf/issues/24)) ([c3b2bca](https://github.com/LeafdTK/leaf/commit/c3b2bca293bda8b1b7ca63210baa915f6b2c85b0))

## [0.2.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.1.0...frontend/v0.2.0) (2026-06-16)


### Features

* show app version on user settings page ([#22](https://github.com/LeafdTK/leaf/issues/22)) ([26b0522](https://github.com/LeafdTK/leaf/commit/26b052287c7c3c4b0b7f32afa5b95c7d15c16dde))

## [0.1.0](https://github.com/LeafdTK/leaf/compare/frontend/v0.0.1...frontend/v0.1.0) (2026-06-16)


### Features

* SCIM 2.0 user/group provisioning ([#14](https://github.com/LeafdTK/leaf/issues/14)) ([eb242ee](https://github.com/LeafdTK/leaf/commit/eb242ee3cd19bc4b068a045d4772a4bcc17eefc0))

## 0.0.2 (2026-06-16)

### Fixes

- allow dots in github repo names for deploy
