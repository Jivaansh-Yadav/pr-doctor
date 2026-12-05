# Changelog

## [1.0.0](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.3.0...v1.0.0) (2026-12-05)


### ⚠ BREAKING CHANGES

* `Finding.rule` is now `Finding.ruleId` (with `legacyId` alongside), `Finding.explanation` is `why`, and a fix is `{ safety, edits[] }` rather than a single replacement string. Rule slugs still match in `.repo-doctor.yml`.
* rename to repo-doctor and rebuild the config around passes (M16) ([#34](https://github.com/Jivaansh-Yadav/repo-doctor/issues/34))

### Features

* **action:** add the scheduled health report, badge and trend (M20) ([#43](https://github.com/Jivaansh-Yadav/repo-doctor/issues/43)) ([89ec0fc](https://github.com/Jivaansh-Yadav/repo-doctor/commit/89ec0fc0171e7fe50f7af230a827319b5dc92484))
* **cli:** repo-doctor CLI, agent output format, init, and Action pass:auto ([#40](https://github.com/Jivaansh-Yadav/repo-doctor/issues/40)) ([f2bb29e](https://github.com/Jivaansh-Yadav/repo-doctor/commit/f2bb29e0d61ee7b0f633d5a4ef341e1157bca637))
* **dashboard:** export the analysis as a PDF ([#54](https://github.com/Jivaansh-Yadav/repo-doctor/issues/54)) ([2e316a7](https://github.com/Jivaansh-Yadav/repo-doctor/commit/2e316a79f1e8c1317dde3a87859166721d4ab2bd))
* **dashboard:** fold a test panel down to its score ([#53](https://github.com/Jivaansh-Yadav/repo-doctor/issues/53)) ([ee96ad5](https://github.com/Jivaansh-Yadav/repo-doctor/commit/ee96ad5c29cdf869253138058f96820f19e56a1d))
* **dashboard:** link every scored pass to the pull request or commit it read ([#58](https://github.com/Jivaansh-Yadav/repo-doctor/issues/58)) ([db68d33](https://github.com/Jivaansh-Yadav/repo-doctor/commit/db68d33afe2327a81ebc0c37db305668080e0676))
* **dashboard:** repository analytics, prescriptions and portfolio (M28) ([#49](https://github.com/Jivaansh-Yadav/repo-doctor/issues/49)) ([253b984](https://github.com/Jivaansh-Yadav/repo-doctor/commit/253b9849611b88272d2409b715e14f99a2ab8ffb))
* **dashboard:** start the test panels folded, one per rule family ([#59](https://github.com/Jivaansh-Yadav/repo-doctor/issues/59)) ([5cc9c5a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/5cc9c5a05ca56c38bd87a148c5c21d3700183f1a))
* one pass end to end — profiles, baseline, inline ignores (M18) ([#38](https://github.com/Jivaansh-Yadav/repo-doctor/issues/38)) ([0163abe](https://github.com/Jivaansh-Yadav/repo-doctor/commit/0163abe7d0a150450d406b00140c4930bcbc687c))
* rename to repo-doctor and rebuild the config around passes (M16) ([#34](https://github.com/Jivaansh-Yadav/repo-doctor/issues/34)) ([0f6874e](https://github.com/Jivaansh-Yadav/repo-doctor/commit/0f6874e70ec2665b2f58b6a805393135a955130a))
* rule framework, RepoView and a registry of permanent rule ids (M17) ([#36](https://github.com/Jivaansh-Yadav/repo-doctor/issues/36)) ([2082d9a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/2082d9a87db9965d024a9401e6245cfa7cd965bd))
* **rules:** add the agent-safety rule pack (M22) ([#41](https://github.com/Jivaansh-Yadav/repo-doctor/issues/41)) ([135263b](https://github.com/Jivaansh-Yadav/repo-doctor/commit/135263b96944126270522dda54aa6240b3908dcd))
* **rules:** add the test-integrity and verify rule packs (M23) ([#42](https://github.com/Jivaansh-Yadav/repo-doctor/issues/42)) ([feae63a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/feae63a47d6cb409319e79ec28a8cfc1c1f0cefa))
* **rules:** M27 - CI/CD and containers packs, twelve and eight rules ([6b2e543](https://github.com/Jivaansh-Yadav/repo-doctor/commit/6b2e5431ca9a48887c9b834b345ada04ab796829))


### Fixes

* **dashboard:** balance the two-column pages instead of leaving a void ([#55](https://github.com/Jivaansh-Yadav/repo-doctor/issues/55)) ([c787825](https://github.com/Jivaansh-Yadav/repo-doctor/commit/c787825ebb25da06630cd279322d07af3e597dcd))
* **dashboard:** fold the pull request number into the pass column ([#51](https://github.com/Jivaansh-Yadav/repo-doctor/issues/51)) ([1353f40](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1353f4092f481c5317e6fe2101067ae6163fcd90))
* **dashboard:** score a review by what it found, and fit the register ([#50](https://github.com/Jivaansh-Yadav/repo-doctor/issues/50)) ([eb82e0c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/eb82e0cd4a32bae22e5e9e9469bd56b1322c32b3))
* **dashboard:** separate stacked cards, and stop tables touching the edge ([#52](https://github.com/Jivaansh-Yadav/repo-doctor/issues/52)) ([c174d48](https://github.com/Jivaansh-Yadav/repo-doctor/commit/c174d486ac53e1b8a952844e661c44e9926ce246))
* **naming:** finish the repo-doctor rename where a user can still read the old one ([5185247](https://github.com/Jivaansh-Yadav/repo-doctor/commit/5185247394d64b3b0ea2112b2ef34e11080caa16))
* **rules:** stop the scan reporting this repository's own fixtures ([#45](https://github.com/Jivaansh-Yadav/repo-doctor/issues/45)) ([d9e8899](https://github.com/Jivaansh-Yadav/repo-doctor/commit/d9e8899f04b50b5da5670c57d13da88c45e43155))

## [0.3.0](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.8...v0.3.0) (2026-12-03)


### Features

* SARIF output for code scanning, and a per-rule switch ([#32](https://github.com/Jivaansh-Yadav/repo-doctor/issues/32)) ([1d1f724](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1d1f7246aa658b95dc994923ed897046567a386d))

## [0.2.8](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.7...v0.2.8) (2026-12-02)


### Documentation

* write the comparison for the agents that open the pull requests ([#30](https://github.com/Jivaansh-Yadav/repo-doctor/issues/30)) ([3ec5b56](https://github.com/Jivaansh-Yadav/repo-doctor/commit/3ec5b56b812ea714c0e43d0beb6a8f5f2685727d))

## [0.2.7](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.6...v0.2.7) (2026-12-02)


### Documentation

* explain how it differs from the tools it overlaps with ([#28](https://github.com/Jivaansh-Yadav/repo-doctor/issues/28)) ([638c5a2](https://github.com/Jivaansh-Yadav/repo-doctor/commit/638c5a2f2dc94ba8c3ca12061c2a6e7d798b1e55))

## [0.2.6](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.5...v0.2.6) (2026-12-02)


### Fixes

* cap the webhook body before it is buffered ([#27](https://github.com/Jivaansh-Yadav/repo-doctor/issues/27)) ([91dd49f](https://github.com/Jivaansh-Yadav/repo-doctor/commit/91dd49f2ebaf46ccdd3d8949ef1a26825a9f3c88))
* harden what the reviewers put on the page and what they ask for ([#26](https://github.com/Jivaansh-Yadav/repo-doctor/issues/26)) ([53e5cd3](https://github.com/Jivaansh-Yadav/repo-doctor/commit/53e5cd3499b648352d020f30739ac06cc257139f))
* move the v1 tag with a maintainer command ([#25](https://github.com/Jivaansh-Yadav/repo-doctor/issues/25)) ([b3d7377](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b3d73770bc0ddf0f31076dae3430c1c7b654aa91))
* trigger the major tag workflow from the Release workflow ([#23](https://github.com/Jivaansh-Yadav/repo-doctor/issues/23)) ([75c38d3](https://github.com/Jivaansh-Yadav/repo-doctor/commit/75c38d3c8a3554502fafb37feeb8584ef24d58c6))

## [0.2.5](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.4...v0.2.5) (2026-12-02)


### Documentation

* correct the severity example, add the App creation step, pin the Action to v1 ([#21](https://github.com/Jivaansh-Yadav/repo-doctor/issues/21)) ([b3a7444](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b3a7444095026aa323e78b0e793f83382c9d64d1))
* record why the profile display name matches the commit identity ([#20](https://github.com/Jivaansh-Yadav/repo-doctor/issues/20)) ([b879e83](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b879e83744b29e238749e5edb96fda30d8abd6bc))

## [0.2.4](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.3...v0.2.4) (2026-12-02)


### Documentation

* link the live wiki and correct the test count ([#16](https://github.com/Jivaansh-Yadav/repo-doctor/issues/16)) ([71e563f](https://github.com/Jivaansh-Yadav/repo-doctor/commit/8b633bbafbe2de94ba00f4f0f9d1975fe29f3efd))

## [0.2.3](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.2...v0.2.3) (2026-12-02)


### Documentation

* add a wiki sync script so docs/ renders twice from one source ([#15](https://github.com/Jivaansh-Yadav/repo-doctor/issues/15)) ([cacb28c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/75e6e679edd4d5bd30230673f1103c1a49fa0287))
* **core:** tighten the summary spacing and document how reviews are retired ([#13](https://github.com/Jivaansh-Yadav/repo-doctor/issues/13)) ([5dc061c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/872324cb13d7f6095aef22d66ab6108d7abc898b))

## [0.2.2](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.1...v0.2.2) (2026-12-02)


### Fixes

* **reviews:** retire the previous review instead of asking GitHub to dismiss it ([#11](https://github.com/Jivaansh-Yadav/repo-doctor/issues/11)) ([cb312a9](https://github.com/Jivaansh-Yadav/repo-doctor/commit/f338b466ddb3bcc9e20c7bac0aaf361cb9676c82))

## [0.2.1](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.0...v0.2.1) (2026-12-02)


### Fixes

* **reviews:** stop stacking identical passing reviews on every push ([#9](https://github.com/Jivaansh-Yadav/repo-doctor/issues/9)) ([6de08d6](https://github.com/Jivaansh-Yadav/repo-doctor/commit/cc5a5a29315401acb221bf58b92d63df025715c4))

## [0.2.0](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.1.0...v0.2.0) (2026-12-02)


### Features

* PR Doctor — security review for pull request diffs ([35e5606](https://github.com/Jivaansh-Yadav/repo-doctor/commit/46d84572a5751a43086d14177bdfaaebf36a1743))


### Fixes

* **action:** run on node24 and stop promising App-only slash commands ([f98316d](https://github.com/Jivaansh-Yadav/repo-doctor/commit/d7c415eb7c6d0c8122930f2b0b57526ef5bde664))
* **release:** put the version marker where release-please actually looks ([#8](https://github.com/Jivaansh-Yadav/repo-doctor/issues/8)) ([4aa889e](https://github.com/Jivaansh-Yadav/repo-doctor/commit/cca4e4e69487da8ea7d2e0737aede980935591d7))


### Documentation

* add the full documentation set ([#6](https://github.com/Jivaansh-Yadav/repo-doctor/issues/6)) ([b125979](https://github.com/Jivaansh-Yadav/repo-doctor/commit/2ac761750989ff8fe9b6495a0ede1b092b3c0f91))
