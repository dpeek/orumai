import Foundation

public enum APIError: Error, Sendable, Equatable {
    case invalidCredentials, unauthorized, forbidden, vaultNotConfigured, unavailable, invalidResponse
}

// Only the account cookie may cross from the app's WebKit store to the native
// client. Neither this credential nor an AccountSession is sent to JavaScript.
public struct BrowserCredential: Sendable, Equatable, CustomStringConvertible {
    fileprivate static let name = "__Host-effect-auth-session"
    let cookieValue: String
    let origin: URL
    let expiresAt: Date

    public var description: String { "BrowserCredential(<redacted>)" }

    public static func select(_ cookies: [HTTPCookie], origin: URL) -> Self? {
        guard let trusted = OrumaiAPI.allowedOrigin(origin) else { return nil }
        // Only the Dev web view uses the localhost alias. Native requests
        // and production WebKit always use the server's __Host- cookie.
        let cookieName: String
        if trusted == OrumaiAPI.production {
            cookieName = name
        } else if trusted.host == "localhost" {
            cookieName = "orumai-dev-session"
        } else {
            return nil
        }
        let scoped = cookies.filter { $0.domain == trusted.host }
        guard let cookie = try? parse(scoped, origin: trusted, name: cookieName) else { return nil }
        // WebKit can round the fractional part when persisting a cookie.
        // Never extend the deadline, even by a fraction of a second.
        let expiry = Date(timeIntervalSince1970: cookie.expiresAt.timeIntervalSince1970.rounded(.down))
        guard expiry > Date() else { return nil }
        return Self(cookieValue: cookie.cookieValue, origin: trusted, expiresAt: expiry)
    }

    fileprivate static func parse(_ cookies: [HTTPCookie], origin: URL, name: String) throws -> Self? {
        let matches = cookies.filter { $0.name == name }
        guard let cookie = matches.first else { return nil }
        guard matches.count == 1, cookie.domain == origin.host, cookie.path == "/",
            cookie.isSecure, cookie.isHTTPOnly, let expiry = cookie.expiresDate
        else { throw APIError.invalidResponse }
        guard expiry > Date(), !cookie.value.isEmpty else { throw APIError.unauthorized }
        let credential = Self(cookieValue: cookie.value, origin: origin, expiresAt: expiry)
        guard credential.validToken else { throw APIError.invalidResponse }
        return credential
    }

    // @yielded/auth stateful sessions issue 32 random bytes in unpadded base64url.
    fileprivate var validToken: Bool {
        cookieValue.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil
    }

    public func matches(_ session: AccountSession) -> Bool {
        session.cookieValue == cookieValue && session.origin == origin
            && session.expiresAt > Date() && session.expiresAt <= expiresAt
    }
}

public struct AccountSession: Codable, Sendable, Equatable, CustomStringConvertible {
    public let accountID: String
    public let email: String
    public let expiresAt: Date
    let cookieValue: String
    let origin: URL

    public var description: String { "AccountSession(<redacted>)" }

    fileprivate var credential: BrowserCredential {
        BrowserCredential(cookieValue: cookieValue, origin: origin, expiresAt: expiresAt)
    }

    init(
        accountID: String, email: String, expiresAt: Date, cookieValue: String,
        origin: URL = OrumaiAPI.production
    ) {
        self.accountID = accountID
        self.email = email
        self.expiresAt = expiresAt
        self.cookieValue = cookieValue
        self.origin = origin
    }
}

// Same wire contract as apps/web/src/auth-contract.ts. Only explicit,
// origin-bound credentials are sent. URLSession has no automatic cookie store.
public struct OrumaiAPI: Sendable {
    typealias Transport = @Sendable (URLRequest) async throws -> (Data, URLResponse)
    static let production = URL(string: "https://orumai.app")!
    private let origin: URL?
    private let transport: Transport

    public init() {
        self.init(origin: AppleEnvironment.current?.origin)
    }

    // The app uses localhost for development. Tests can also inject the
    // disposable Worker on 127.0.0.1. Unknown bundles have no usable origin.
    fileprivate static func allowedOrigin(_ url: URL) -> URL? {
        if url == production { return production }
        guard let host = url.host, let port = url.port, (1...65535).contains(port),
            host == "127.0.0.1" || (host == "localhost" && port >= 1024),
            let local = URL(string: "http://\(host):\(port)"),
            url == local || url.absoluteString == local.absoluteString + "/"
        else { return nil }
        return local
    }

    init(origin: URL?, transport: Transport? = nil) {
        self.origin = origin.flatMap(Self.allowedOrigin)
        if let transport {
            self.transport = transport
        } else {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.httpCookieStorage = nil
            configuration.httpShouldSetCookies = false
            configuration.urlCredentialStorage = nil
            configuration.urlCache = nil
            configuration.timeoutIntervalForResource = 60
            let client = URLSession(configuration: configuration)
            self.transport = { request in
                try await client.data(for: request, delegate: NoRedirects())
            }
        }
    }

    public func signIn(email: String, password: String) async throws -> AccountSession {
        let payload = ["payload": ["email": email, "password": password]]
        guard let body = try? JSONEncoder().encode(payload) else { throw APIError.invalidCredentials }
        let (data, response) = try await request("/api/auth/signIn", body: body)
        guard let result = try? JSONDecoder().decode(SignIn.self, from: data),
            result._tag == "Success", result.value._tag == "Authenticated",
            let cookie = try credential(response)
        else { throw APIError.invalidResponse }
        return try accountSession(result.value.session, cookie: cookie)
    }

    public func browserSession(_ credential: BrowserCredential) async throws -> AccountSession {
        let (data, response) = try await request("/api/auth/requireSession", credential: credential)
        guard let result = try? JSONDecoder().decode(RequiredSession.self, from: data),
            result._tag == "Success"
        else { throw APIError.invalidResponse }
        // A native read cannot rotate WebKit's credential behind its back.
        if let replacement = try self.credential(response),
            replacement.cookieValue != credential.cookieValue
        {
            throw APIError.unauthorized
        }
        return try accountSession(result.value, cookie: credential)
    }

    private func accountSession(_ session: SignIn.Session, cookie: BrowserCredential) throws -> AccountSession
    {
        guard !session.subjectId.isEmpty, !session.claims.email.isEmpty else {
            throw APIError.invalidResponse
        }
        let deadline = min(session.expiresAt, session.absoluteExpiresAt ?? session.expiresAt)
        let expiresAt = min(cookie.expiresAt, Date(timeIntervalSince1970: deadline / 1000))
        guard expiresAt > Date() else { throw APIError.unauthorized }
        return AccountSession(
            accountID: session.subjectId, email: session.claims.email, expiresAt: expiresAt,
            cookieValue: cookie.cookieValue, origin: cookie.origin)
    }

    public func snapshot(session: AccountSession) async throws -> (session: AccountSession, data: Data) {
        let (data, response) = try await request("/api/vault/items", credential: session.credential)
        guard let cookie = try credential(response) else { return (session, data) }
        let updated = AccountSession(
            accountID: session.accountID, email: session.email, expiresAt: cookie.expiresAt,
            cookieValue: cookie.cookieValue, origin: session.origin)
        return (updated, data)
    }

    // The editor preserves existing passkeys. Import accepts a new, fully
    // encrypted login and is idempotent for the same encrypted payload.
    func importPasskey(_ body: Data, session: AccountSession) async throws {
        struct Receipt: Decodable {
            let items: Int
            let folders: Int
        }
        let (data, response) = try await request(
            "/api/vault/import", credential: session.credential, body: body)
        guard let result = try? JSONDecoder().decode(Receipt.self, from: data),
            result.items == 1, result.folders == 0,
            try credential(response).map({ $0.cookieValue == session.cookieValue }) ?? true
        else { throw APIError.invalidResponse }
    }

    public func signOut(session: AccountSession) async throws {
        let (data, _) = try await request(
            "/api/auth/signOut", credential: session.credential, body: Data("{}".utf8))
        guard let result = try? JSONDecoder().decode(SignOut.self, from: data),
            result._tag == "Success", result.value.clearCredential
        else { throw APIError.invalidResponse }
        // Yielded Auth can report SessionSignOutUnavailable inside HTTP 200.
        guard result.value.invalidation == "revoked" || result.value.invalidation == "already-invalid"
        else { throw APIError.unavailable }
    }

    private func request(
        _ path: String, credential: BrowserCredential? = nil, body: Data? = nil
    ) async throws -> (Data, HTTPURLResponse) {
        guard let origin else { throw APIError.unavailable }
        let url = origin.appending(path: path)
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let credential {
            guard credential.origin == origin, credential.expiresAt > Date(), credential.validToken
            else { throw APIError.unauthorized }
            request.setValue(
                "\(BrowserCredential.name)=\(credential.cookieValue)", forHTTPHeaderField: "Cookie")
        }
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("1", forHTTPHeaderField: "x-effect-auth-csrf")
        }

        let (data, raw): (Data, URLResponse)
        do {
            (data, raw) = try await transport(request)
        } catch {
            try Task.checkCancellation()
            throw APIError.unavailable
        }
        try Task.checkCancellation()
        guard let response = raw as? HTTPURLResponse, response.url == url else {
            throw APIError.invalidResponse
        }
        switch response.statusCode {
        case 200:
            guard response.mimeType == "application/json", !data.isEmpty else {
                throw APIError.invalidResponse
            }
            return (data, response)
        case 400 where path == "/api/auth/signIn" || path == "/api/auth/requireSession":
            let failure = try? JSONDecoder().decode(AuthFailure.self, from: data)
            if failure?._tag == "Failure" {
                switch failure?.error._tag {
                case "PasswordRejected": throw APIError.invalidCredentials
                case "AuthenticationRequired", "SessionInvalid": throw APIError.unauthorized
                default: break
                }
            }
            throw APIError.unavailable
        case 401: throw APIError.unauthorized
        case 403: throw APIError.forbidden
        case 404 where path == "/api/vault/items": throw APIError.vaultNotConfigured
        case 408, 429, 500...599: throw APIError.unavailable
        default: throw APIError.invalidResponse
        }
    }

    private func credential(_ response: HTTPURLResponse) throws -> BrowserCredential? {
        guard let origin, let header = response.value(forHTTPHeaderField: "Set-Cookie") else { return nil }
        // Yielded Auth also issues a Secure, HttpOnly __Host- cookie on localhost.
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: origin)
        return try BrowserCredential.parse(cookies, origin: origin, name: BrowserCredential.name)
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession, task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
            completionHandler: @escaping @Sendable (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }

    private struct SignIn: Decodable {
        let _tag: String
        let value: Completion
        struct Completion: Decodable {
            let _tag: String
            let session: Session
        }
        struct Session: Decodable {
            let subjectId: String
            let claims: Claims
            let expiresAt: Double
            let absoluteExpiresAt: Double?
        }
        struct Claims: Decodable { let email: String }
    }

    private struct RequiredSession: Decodable {
        let _tag: String
        let value: SignIn.Session
    }

    private struct AuthFailure: Decodable {
        let _tag: String
        let error: Reason
        struct Reason: Decodable { let _tag: String }
    }

    private struct SignOut: Decodable {
        let _tag: String
        let value: Result
        struct Result: Decodable {
            let clearCredential: Bool
            let invalidation: String?
        }
    }
}
