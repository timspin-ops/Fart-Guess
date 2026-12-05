import UIKit
import AVFoundation
import Capacitor

@objc(TootAudioSessionPlugin)
public class TootAudioSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TootAudioSessionPlugin"
    public let jsName = "TootAudioSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setPlayback", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPlayAndRecord", returnType: CAPPluginReturnPromise)
    ]

    @objc func setPlayback(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
                try session.setActive(true)
                call.resolve(["category": "playback"])
            } catch {
                call.reject("AVAudioSession playback setup failed: \(error.localizedDescription)")
            }
        }
    }

    @objc func setPlayAndRecord(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        let activateRecordSession = {
            DispatchQueue.main.async {
                do {
                    try session.setCategory(
                        .playAndRecord,
                        mode: .default,
                        options: [.defaultToSpeaker, .allowBluetooth, .mixWithOthers]
                    )
                    try session.setActive(true)
                    try? session.overrideOutputAudioPort(.speaker)
                    call.resolve(["granted": true, "category": "playAndRecord"])
                } catch {
                    call.reject("AVAudioSession playAndRecord setup failed: \(error.localizedDescription)")
                }
            }
        }

        switch session.recordPermission {
        case .granted:
            activateRecordSession()
        case .denied:
            call.resolve(["granted": false, "category": "denied"])
        case .undetermined:
            session.requestRecordPermission { granted in
                if granted {
                    activateRecordSession()
                } else {
                    call.resolve(["granted": false, "category": "denied"])
                }
            }
        @unknown default:
            activateRecordSession()
        }
    }
}

class TootBridgeViewController: CAPBridgeViewController {
    override open var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }

    override open func viewDidLoad() {
        super.viewDidLoad()
        let labDark = UIColor(red: 6.0 / 255.0, green: 18.0 / 255.0, blue: 13.0 / 255.0, alpha: 1.0)
        view.backgroundColor = labDark
        webView?.isOpaque = false
        webView?.backgroundColor = labDark
        webView?.scrollView.backgroundColor = labDark
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
    }

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(TootAudioSessionPlugin())
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = TootBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
