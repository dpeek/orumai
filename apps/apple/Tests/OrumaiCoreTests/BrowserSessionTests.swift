import Foundation
import Testing

@testable import OrumaiCore

struct BrowserSessionTests {
    private let production = OrumaiAPI.production
    private let dev = URL(string: "http://localhost:1337")!
    private let name = "__Host-effect-auth-session"
    private let alias = "orumai-dev-session"
    private let token = String(repeating: "a", count: 43)
    private let attributes = "Max-Age=3600; Secure; HttpOnly; Path=/"

    private func cookies(_ header: String, at origin: URL) -> [HTTPCookie] {
        HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: origin)
    }

    private func fixture() throws -> BrowserCredential {
        let cookies = cookies("\(name)=\(token); \(attributes)", at: production)
        return try #require(BrowserCredential.select(cookies, origin: production))
    }

    private func success(after interval: TimeInterval) -> String {
        let expiry = Int(Date().addingTimeInterval(interval).timeIntervalSince1970 * 1000)
        return """
            {"_tag":"Success","value":{"subjectId":"owner","claims":{"email":"fixture@orumai.test"},
              "expiresAt":\(expiry),"absoluteExpiresAt":\(expiry + 5000)}}
            """
    }

    private func reply(
        _ request: URLRequest, _ body: String, status: Int = 200, cookie: String? = nil
    ) -> (Data, URLResponse) {
        var headers = ["Content-Type": "application/json"]
        headers["Set-Cookie"] = cookie
        let response = HTTPURLResponse(
            url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        return (Data(body.utf8), response)
    }

    @Test func selectsOnlyOneValidHostCookie() throws {
        let header = "\(name)=\(token); \(attributes)"
        let valid = cookies(header, at: production)
        let other = cookies("preference=one; Path=/", at: production)
        let credential = try #require(BrowserCredential.select(other + valid, origin: production))
        let unrelated = cookies(header, at: URL(string: "https://other.orumai.app")!)
        #expect(BrowserCredential.select(unrelated + valid, origin: production) == credential)
        #expect(!String(reflecting: credential).contains(token))
        let expiry = try #require(valid.first?.expiresDate)
        #expect(credential.expiresAt.timeIntervalSince1970 == expiry.timeIntervalSince1970.rounded(.down))
        for rejected in [
            valid + valid, other,
            cookies(header.replacingOccurrences(of: "Secure;", with: ""), at: production),
            cookies(header.replacingOccurrences(of: "HttpOnly;", with: ""), at: production),
            cookies(header.replacingOccurrences(of: "Path=/", with: "Path=/app"), at: production),
            cookies(header.replacingOccurrences(of: "3600", with: "0"), at: production),
            cookies(header.replacingOccurrences(of: "Max-Age=3600;", with: ""), at: production),
            cookies(header, at: URL(string: "https://other.orumai.app")!),
            cookies("\(alias)=\(token); \(attributes)", at: production),
            cookies("\(name)=short; \(attributes)", at: production),
        ] {
            #expect(BrowserCredential.select(rejected, origin: production) == nil)
        }
        for wrong in ["http://orumai.app", "https://orumai.app:4321", "https://other.test"] {
            let url = try #require(URL(string: wrong))
            #expect(BrowserCredential.select(cookies(header, at: url), origin: url) == nil)
        }
    }

    @Test func validatesIdentityAndBoundsLifetime() async throws {
        let cookie = try fixture()
        let api = OrumaiAPI(origin: production) { request in
            #expect(request.url == production.appending(path: "/api/auth/requireSession"))
            #expect(request.httpMethod == "GET" && request.httpBody == nil)
            #expect(!request.httpShouldHandleCookies)
            #expect(request.value(forHTTPHeaderField: "Cookie") == "\(name)=\(token)")
            return reply(request, success(after: 300))
        }
        let session = try await api.browserSession(cookie)
        #expect(cookie.matches(session))
        #expect(session.accountID == "owner" && session.email == "fixture@orumai.test")
        #expect((295...301).contains(session.expiresAt.timeIntervalSinceNow))
        let longSession = OrumaiAPI(origin: production) { reply($0, success(after: 7200)) }
        let capped = try await longSession.browserSession(cookie)
        #expect(capped.expiresAt == cookie.expiresAt)
        #expect(cookie.matches(capped))
        for mismatch in [
            BrowserCredential(cookieValue: token, origin: dev, expiresAt: cookie.expiresAt),
            BrowserCredential(
                cookieValue: token, origin: production, expiresAt: Date().addingTimeInterval(90)),
            BrowserCredential(
                cookieValue: String(repeating: "b", count: 43), origin: production,
                expiresAt: cookie.expiresAt),
        ] {
            #expect(!mismatch.matches(session))
        }
    }

    @Test func developmentAliasIsConfinedToOneLocalOrigin() async throws {
        // Construct the fixture using HTTPS so older Foundation releases
        // preserve Secure cookies. The binding under test is the Dev origin.
        let local = cookies("\(alias)=\(token); \(attributes)", at: URL(string: "https://localhost")!)
        let cookie = try #require(BrowserCredential.select(local, origin: dev))
        #expect(
            BrowserCredential.select(cookies("\(name)=\(token); \(attributes)", at: dev), origin: dev) == nil)
        let api = OrumaiAPI(origin: dev) { request in
            #expect(request.value(forHTTPHeaderField: "Cookie") == "\(name)=\(token)")
            return reply(request, success(after: 120))
        }
        let session = try await api.browserSession(cookie)
        #expect(cookie.matches(session))
        for origin in [production, URL(string: "http://localhost:1338")!] {
            let foreign = OrumaiAPI(origin: origin) { _ in
                Issue.record("Credential escaped its origin")
                throw APIError.unavailable
            }
            await #expect(throws: APIError.unauthorized) { try await foreign.browserSession(cookie) }
        }
    }

    @Test func distinguishesRevocationFromTemporaryFailureAndRejectsUnexpectedResponses() async throws {
        let cookie = try fixture()
        let rotated = "\(name)=\(String(repeating: "b", count: 43)); \(attributes)"
        for (status, body, header, expected): (Int, String, String?, APIError) in [
            (400, #"{"_tag":"Failure","error":{"_tag":"AuthenticationRequired"}}"#, nil, .unauthorized),
            (400, #"{"_tag":"Failure","error":{"_tag":"SessionUnavailable"}}"#, nil, .unavailable),
            (503, "{}", nil, .unavailable),
            (401, "{}", nil, .unauthorized),
            (200, "{}", nil, .invalidResponse),
            (200, success(after: -10), nil, .unauthorized),
            (200, success(after: 1200), rotated, .unauthorized),
        ] {
            let api = OrumaiAPI(origin: production) { reply($0, body, status: status, cookie: header) }
            await #expect(throws: expected) { try await api.browserSession(cookie) }
        }
    }
}
