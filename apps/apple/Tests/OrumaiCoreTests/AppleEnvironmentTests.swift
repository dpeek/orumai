import Foundation
import Testing

@testable import OrumaiCore

struct AppleEnvironmentTests {
    private let appID = "com.dpeek.orumai"
    private let dailyGroup = "TEAM123456.com.dpeek.orumai.autofill"
    private let devGroup = "TEAM123456.com.dpeek.orumai.dev.autofill"

    @Test func dailyAppAndProviderIgnoreDevSettings() throws {
        for id in [appID, appID + ".provider"] {
            let environment = try #require(AppleEnvironment(bundleIdentifier: id, devPort: "4321"))
            #expect(environment.home.absoluteString == "https://orumai.app/app")
            #expect(environment.title == "Orumai")
            #expect(!environment.isDevelopment && environment.localServerHint == nil)
            #expect(environment.acceptsKeychainGroup(dailyGroup))
            #expect(!environment.acceptsKeychainGroup(devGroup))
            #expect(environment.contains(URL(string: "https://orumai.app:443/app/vault")!))
            #expect(!environment.contains(URL(string: "http://localhost:4321/app")!))
            #expect(!environment.contains(URL(string: "https://orumai.app:4321/app")!))
        }
        #expect(AppleEnvironment(bundleIdentifier: nil, devPort: nil) == nil)
        #expect(AppleEnvironment(bundleIdentifier: appID + ".dev.other", devPort: "1337") == nil)
    }

    #if os(macOS)
    @Test func devAppAndProviderShareOnlyTheirLocalOriginAndGroup() throws {
        for id in [appID + ".dev", appID + ".dev.provider"] {
            let environment = try #require(AppleEnvironment(bundleIdentifier: id, devPort: "4321"))
            #expect(environment.home.absoluteString == "http://localhost:4321/app")
            #expect(environment.title == "Orumai Dev")
            #expect(environment.isDevelopment)
            #expect(environment.localServerHint?.contains("bun run dev --port 4321") == true)
            #expect(environment.acceptsKeychainGroup(devGroup))
            #expect(!environment.acceptsKeychainGroup(dailyGroup))
            #expect(!environment.acceptsKeychainGroup("other." + devGroup))
            #expect(!environment.acceptsKeychainGroup("$(AppIdentifierPrefix)" + appID + ".dev.autofill"))
            #expect(environment.contains(URL(string: "http://localhost:4321/app/vault?test=1")!))
            for link in [
                "http://localhost:1337", "http://localhost.other.test:4321",
                "http://localhost:4321@other.test",
                "http://user@localhost:4321", "http://127.0.0.1:4321", "https://localhost:4321",
                "https://orumai.app", "http://localhost",
            ] {
                let url = try #require(URL(string: link))
                #expect(!environment.contains(url))
            }
        }
    }

    @Test func missingOrInvalidPortStaysOnTheDefaultDeveloperServer() throws {
        for port in [nil, "", "0", "443", "65536", " 4321", "4321@other.test", "https://orumai.app"] {
            let environment = try #require(AppleEnvironment(bundleIdentifier: appID + ".dev", devPort: port))
            #expect(environment.origin.absoluteString == "http://localhost:1337")
        }
    }
    #else
    @Test func devIdentityRequiresAMac() {
        #expect(AppleEnvironment(bundleIdentifier: appID + ".dev", devPort: nil) == nil)
        #expect(AppleEnvironment(bundleIdentifier: appID + ".dev.provider", devPort: nil) == nil)
    }
    #endif

    @Test func nativeClientRejectsUnrecognizedOriginsBeforeSending() async {
        for origin in [
            nil, "http://localhost:443", "http://localhost:65536", "http://localhost:1337@other.test",
            "http://localhost:1337/api", "https://other.test", "http://orumai.app", "http://127.0.0.2:1337",
        ] {
            let api = OrumaiAPI(origin: origin.flatMap(URL.init(string:))) { _ in
                Issue.record("Rejected origin reached the transport")
                throw APIError.unavailable
            }
            await #expect(throws: APIError.unavailable) {
                try await api.signIn(email: "local@example.test", password: "fixture")
            }
        }
    }

    #if os(macOS)
    @Test func localhostUsesTheSecureHostCookieAndRejectsSessionReuseAcrossServers() async throws {
        let origin = URL(string: "http://localhost:1337")!
        let cookie = "__Host-effect-auth-session=" + String(repeating: "a", count: 43)
        let api = OrumaiAPI(origin: origin) { request in
            #expect(request.url == origin.appending(path: "/api/auth/signIn"))
            #expect(request.value(forHTTPHeaderField: "Origin") == origin.absoluteString)
            #expect(!request.httpShouldHandleCookies)
            let body = """
                {"_tag":"Success","value":{"_tag":"Authenticated","session":{
                "subjectId":"owner","expiresAt":\(Int(Date().timeIntervalSince1970 + 3600) * 1000),
                "claims":{"email":"local@example.test"}}}}
                """
            let headers = [
                "Content-Type": "application/json",
                "Set-Cookie": cookie + "; Max-Age=3600; Path=/; HttpOnly; Secure; SameSite=Lax",
            ]
            let response = HTTPURLResponse(
                url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
            return (Data(body.utf8), response)
        }
        let session = try await api.signIn(email: "local@example.test", password: "fixture")
        #expect(session.origin == origin)
        for other in [OrumaiAPI.production, URL(string: "http://localhost:1338")!] {
            let foreign = OrumaiAPI(origin: other) { _ in
                Issue.record("A local session crossed a server boundary")
                throw APIError.unavailable
            }
            await #expect(throws: APIError.unauthorized) { try await foreign.snapshot(session: session) }
        }
    }
    #endif
}
