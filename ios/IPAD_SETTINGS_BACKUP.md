# iPad Support Settings Backup (For Re-Enabling Native iPad Later)

Native iPad targeting was temporarily disabled for v1.0 App Store submission so App Store Connect treats **Guess The Fart** as an **iPhone-only** app and does not require 13-inch iPad screenshots.

> **Note:** All web/CSS responsive layout work in `labs/` and iOS audio session handling in `js/audioEngine.js` remain **100% intact**. Even as an iPhone-only target (`TARGETED_DEVICE_FAMILY = 1`), the app can still be installed and run on iPads in iPhone compatibility mode.

---

## How to Re-Enable Native iPad Support Later

### 1. `ios/App/App.xcodeproj/project.pbxproj`
In both the `Debug` (`504EC3171FED79650016851F`) and `Release` (`504EC3181FED79650016851F`) `XCBuildConfiguration` blocks for target `App`:

Replace:
```
				SUPPORTS_MACCATALYST = NO;
				TARGETED_DEVICE_FAMILY = 1;
```

With:
```
				TARGETED_DEVICE_FAMILY = "1,2";
```

### 2. `ios/App/App/Info.plist`
Restore the `UISupportedInterfaceOrientations~ipad` block right after `UISupportedInterfaceOrientations`:

```xml
	<key>UISupportedInterfaceOrientations~ipad</key>
	<array>
		<string>UIInterfaceOrientationPortrait</string>
		<string>UIInterfaceOrientationPortraitUpsideDown</string>
		<string>UIInterfaceOrientationLandscapeLeft</string>
		<string>UIInterfaceOrientationLandscapeRight</string>
	</array>
```

### 3. Rebuild & Upload
Commit and push to GitHub, then run the **Build iOS App (TestFlight)** workflow (`.github/workflows/ios-testflight.yml`). App Store Connect will once again recognize the binary as Universal (iPhone + iPad) and accept 13-inch iPad screenshots.
