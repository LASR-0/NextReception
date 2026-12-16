import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import HTTPTypes
import OpenAPIRuntime

/// Why a request to the server didn't give what was asked, as the screens
/// need to know it (brief 6, constraints): back to pairing, the visitor's
/// answer refused, wait and retry, or the offline screen.
public enum KioskFailure: Error, Equatable, Sendable {
    /// No token, or one that no longer names a paired iPad (D70): forget it
    /// and go back to pairing.
    case notPaired
    /// The request was refused as it was: the server's message, in plain
    /// words, and each problem's place and rule (D76's `{ path, rule }`).
    case refused(message: String, problems: [Problem])
    /// What was asked for isn't there: the site isn't published, or the
    /// visit or image has gone.
    case notFound(message: String)
    /// It can't be done as things are, such as signing out a delivery.
    case conflict(message: String)
    /// Over the iPad's rate limit, or pairing is paused (D71, D72): try
    /// again after this many seconds.
    case busy(retryAfterSeconds: Int)
    /// The server answered with an error of its own.
    case serverError
    /// The server couldn't be reached: no network, no answer in time, or a
    /// certificate the iPad doesn't trust.
    case unreachable
    /// An answer the contract doesn't describe, or one that can't be read.
    case unexpected(status: Int)

    /// One problem with a refused request.
    public struct Problem: Equatable, Sendable {
        /// Where in the request, such as `answers[2].value`.
        public let path: String
        /// Which rule it breaks, a stable name, such as `answer_required`.
        public let rule: String

        public init(path: String, rule: String) {
            self.path = path
            self.rule = rule
        }
    }

    /// How long to wait after a 429 without a readable Retry-After.
    static let defaultRetryAfterSeconds = 60

    /// The failure an error answer stands for.
    init(status: Int, error: Components.Schemas.ErrorResponse?, retryAfter: String?) {
        let message = error?.error.message ?? ""
        switch status {
        case 401:
            self = .notPaired
        case 400, 413:
            self = .refused(
                message: message,
                problems: (error?.error.details ?? []).map { Problem(path: $0.path, rule: $0.rule) }
            )
        case 404:
            self = .notFound(message: message)
        case 409:
            self = .conflict(message: message)
        case 429:
            let seconds = retryAfter.flatMap { Int($0) }.flatMap { $0 >= 0 ? $0 : nil }
            self = .busy(retryAfterSeconds: seconds ?? Self.defaultRetryAfterSeconds)
        case 500...599:
            self = .serverError
        default:
            self = .unexpected(status: status)
        }
    }

    /// Any error from a call through the generated client, as a failure.
    init(_ error: any Error) {
        if let failure = error as? KioskFailure {
            self = failure
        } else if let clientError = error as? ClientError {
            if let failure = clientError.underlyingError as? KioskFailure {
                self = failure
            } else if clientError.underlyingError is URLError {
                self = .unreachable
            } else {
                self = .unexpected(status: clientError.response.map { $0.status.code } ?? 0)
            }
        } else if error is URLError {
            self = .unreachable
        } else {
            self = .unexpected(status: 0)
        }
    }
}

/// Turns every error answer into a KioskFailure before the generated client
/// reads it, so each call has one place its failures come from. Successes
/// and 304 Not Modified pass through.
struct FailureMiddleware: ClientMiddleware {
    /// The most of an error answer's body that's read.
    static let errorBodyLimit = 64 * 1024

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let (response, responseBody) = try await next(request, body, baseURL)
        let status = response.status.code
        if (200..<400).contains(status) {
            return (response, responseBody)
        }
        var error: Components.Schemas.ErrorResponse?
        if let responseBody,
           let data = try? await Data(collecting: responseBody, upTo: Self.errorBodyLimit) {
            error = try? JSONDecoder().decode(Components.Schemas.ErrorResponse.self, from: data)
        }
        throw KioskFailure(
            status: status,
            error: error,
            retryAfter: response.headerFields[.retryAfter]
        )
    }
}

/// Sends the iPad's token, once it's paired.
struct TokenMiddleware: ClientMiddleware {
    let token: String?

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var request = request
        if let token {
            request.headerFields[.authorization] = "Bearer \(token)"
        }
        return try await next(request, body, baseURL)
    }
}
