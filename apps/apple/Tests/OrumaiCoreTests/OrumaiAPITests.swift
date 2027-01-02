import Foundation
import Testing

@testable import OrumaiCore

struct OrumaiAPITests {
    // Mock transport only. Older iOS releases reject Secure response cookies
    // parsed against a non-HTTPS URL, even for a loopback address.
    private let origin = OrumaiAPI.production
    private let cookie = "__Host-effect-auth-session"
    private let token = String(repeating: "a", count: 43)
    private let attributes = "Max-Age=3600; Path=/; HttpOnly; Secure; SameSite=Lax"
    private let email = "native@example.test"

    private var session: AccountSession {
        AccountSession(
            accountID: "owner", email: email, expiresAt: Date().addingTimeInterval(1200),
            cookieValue: token, origin: origin)
    }

    private var success: String {
        """
        {"_tag":"Success","value":{"_tag":"Authenticated","session":{
          "subjectId":"owner","expiresAt":\(Int(Date().timeIntervalSince1970 + 7200) * 1000),
          "claims":{"email":"\(email)"}}}}
        """
    }

    private func reply(
        _ request: URLRequest, status: Int = 200, body: String = "{}", setCookie: String? = nil,
        url: URL? = nil
    ) -> (Data, URLResponse) {
        var headers = ["Content-Type": "application/json; charset=utf-8"]
        headers["Set-Cookie"] = setCookie
        let response = HTTPURLResponse(
            url: url ?? request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        return (Data(body.utf8), response)
    }

    @Test func authenticatesAndUsesOnlyTheRotatedAccountCookie() async throws {
        let replacement = String(repeating: "b", count: 43)
        let api = OrumaiAPI(origin: origin) { request in
            #expect(!request.httpShouldHandleCookies)
            #expect(request.cachePolicy == .reloadIgnoringLocalCacheData)
            let path = request.url!.path
            #expect(request.url == origin.appending(path: path))
            let credential = request.value(forHTTPHeaderField: "Cookie")
            if request.httpMethod == "POST" {
                #expect(request.value(forHTTPHeaderField: "Origin") == origin.absoluteString)
                #expect(request.value(forHTTPHeaderField: "x-effect-auth-csrf") == "1")
                #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
            }
            switch path {
            case "/api/auth/signIn":
                #expect(request.httpMethod == "POST")
                #expect(credential == nil)
                let body = try JSONDecoder().decode([String: [String: String]].self, from: request.httpBody!)
                #expect(body == ["payload": ["email": email, "password": "fixture only"]])
                return reply(
                    request, body: success, setCookie: "other=x; Path=/, \(cookie)=\(token); \(attributes)")
            case "/api/vault/items":
                #expect(request.httpMethod == "GET")
                #expect(request.httpBody == nil)
                #expect(credential == "\(cookie)=\(token)")
                return reply(
                    request, body: #"{"items":[]}"#, setCookie: "\(cookie)=\(replacement); \(attributes)")
            case "/api/auth/signOut":
                #expect(request.httpMethod == "POST")
                #expect(request.httpBody == Data("{}".utf8))
                #expect(credential == "\(cookie)=\(replacement)")
                return reply(
                    request,
                    body: #"{"_tag":"Success","value":{"clearCredential":true,"invalidation":"revoked"}}"#)
            default:
                Issue.record("Unexpected endpoint")
                throw APIError.unavailable
            }
        }
        let signedIn = try await api.signIn(email: email, password: "fixture only")
        #expect(signedIn.accountID == "owner")
        #expect(signedIn.email == email)
        #expect((3500...3601).contains(signedIn.expiresAt.timeIntervalSinceNow))
        #expect(!String(reflecting: signedIn).contains(token))
        let data = try JSONEncoder().encode(signedIn)
        let restored = try JSONDecoder().decode(AccountSession.self, from: data)
        let result = try await api.snapshot(session: restored)
        #expect(result.data == Data(#"{"items":[]}"#.utf8))
        #expect(result.session.cookieValue == replacement)
        try await api.signOut(session: result.session)
    }

    @Test func requiresAuthenticatedSessionAndHostOnlyCookie() async throws {
        let valid = "\(cookie)=\(token); \(attributes)"
        for (body, setCookie) in [
            (success, "different=other; \(attributes)"),
            (success, "\(cookie)=short; \(attributes)"),
            (success, valid.replacingOccurrences(of: "Secure;", with: "")),
            (success, valid.replacingOccurrences(of: "HttpOnly;", with: "")),
            (success, valid.replacingOccurrences(of: "Path=/", with: "Path=/other")),
            (success, valid + "; Domain=other.example.test"),
            (#"{"_tag":"Success","value":{"_tag":"PendingAuthentication"}}"#, valid),
        ] {
            let api = OrumaiAPI(origin: origin) { reply($0, body: body, setCookie: setCookie) }
            await #expect(throws: APIError.invalidResponse) {
                try await api.signIn(email: email, password: "fixture")
            }
        }
    }

    @Test func rejectsExpiredMalformedAndWrongOriginSessionsBeforeSending() async throws {
        let api = OrumaiAPI(origin: origin) { _ in
            Issue.record("Should not contact server")
            throw APIError.unavailable
        }
        for invalid in [
            AccountSession(
                accountID: "owner", email: email, expiresAt: .distantPast, cookieValue: token, origin: origin),
            AccountSession(
                accountID: "owner", email: email, expiresAt: .distantFuture, cookieValue: token,
                origin: URL(string: "http://127.0.0.1:8801")!),
            AccountSession(
                accountID: "owner", email: email, expiresAt: .distantFuture,
                cookieValue: token + "; other=value", origin: origin),
        ] {
            await #expect(throws: APIError.unauthorized) { try await api.snapshot(session: invalid) }
        }
    }

    @Test func handlesCredentialFailuresClearingAndServerDenials() async throws {
        let rejected = OrumaiAPI(origin: origin) {
            reply($0, status: 400, body: #"{"_tag":"Failure","error":{"_tag":"PasswordRejected"}}"#)
        }
        await #expect(throws: APIError.invalidCredentials) {
            try await rejected.signIn(email: email, password: "fixture")
        }
        let cleared = OrumaiAPI(origin: origin) {
            reply($0, setCookie: "\(cookie)=; Max-Age=0; Secure; Path=/; HttpOnly")
        }
        await #expect(throws: APIError.unauthorized) { try await cleared.snapshot(session: session) }
        for (status, error): (Int, APIError) in [
            (401, .unauthorized), (403, .forbidden), (404, .vaultNotConfigured), (429, .unavailable),
            (503, .unavailable), (307, .invalidResponse),
        ] {
            let api = OrumaiAPI(origin: origin) { reply($0, status: status) }
            await #expect(throws: error) { try await api.snapshot(session: session) }
        }
    }

    @Test func rejectsUnexpectedFinalURLAndFailedRevocationInsideSuccessEnvelope() async throws {
        let redirected = OrumaiAPI(origin: origin) { reply($0, url: URL(string: "https://other.test/")) }
        await #expect(throws: APIError.invalidResponse) {
            try await redirected.snapshot(session: session)
        }
        let failed = OrumaiAPI(origin: origin) {
            reply(
                $0,
                body:
                    #"{"_tag":"Success","value":{"_tag":"SessionSignOutUnavailable","clearCredential":true}}"#
            )
        }
        await #expect(throws: APIError.unavailable) { try await failed.signOut(session: session) }
    }
}
