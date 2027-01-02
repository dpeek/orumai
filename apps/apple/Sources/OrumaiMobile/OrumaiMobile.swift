import OrumaiCore
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var browser: MobileBrowser?
    private var openSettings = false
    private var shield: UIView?
    private static let shortcut = "com.dpeek.orumai.autofill"

    func scene(
        _ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions
    ) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        self.window = window
        // Hosted tests must never restore a real account or run the upgrade.
        if ProcessInfo.processInfo.environment["ORUMAI_UNIT_TEST_HOST"] == "1" {
            window.rootViewController = UIViewController()
        } else if let environment = AppleEnvironment.current {
            let browser = MobileBrowser(environment: environment)
            self.browser = browser
            window.rootViewController = browser
            openSettings = options.shortcutItem?.type == Self.shortcut
        }
        window.makeKeyAndVisible()
        browser?.openWorkspace()
    }

    func windowScene(
        _ windowScene: UIWindowScene, performActionFor item: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        guard let browser, item.type == Self.shortcut else { return completionHandler(false) }
        browser.showSettings()
        completionHandler(true)
    }

    // Cover both the web workspace and any modal sheet before iOS takes
    // its app-switcher snapshot. A Face ID prompt alone does not lock a draft.
    func sceneWillResignActive(_ scene: UIScene) {
        guard let window, browser != nil, shield == nil else { return }
        browser?.pause()
        let cover = UIView(frame: window.bounds)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.backgroundColor = .systemBackground
        cover.accessibilityViewIsModal = true
        let mark = UIImageView(image: UIImage(systemName: "lock.shield.fill"))
        mark.tintColor = .secondaryLabel
        mark.contentMode = .scaleAspectFit
        mark.frame.size = CGSize(width: 44, height: 44)
        mark.center = cover.center
        mark.autoresizingMask = [
            .flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin,
        ]
        cover.addSubview(mark)
        window.addSubview(cover)
        shield = cover
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        browser?.lockForBackground()
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        browser?.disconnect()
        browser = nil
        window = nil
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        guard let browser else { return }
        Task {
            guard await browser.resume(), scene.activationState == .foregroundActive else { return }
            shield?.removeFromSuperview()
            shield = nil
            if openSettings {
                openSettings = false
                browser.showSettings()
            }
        }
    }
}
