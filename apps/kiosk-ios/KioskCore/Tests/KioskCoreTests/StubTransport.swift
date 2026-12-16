import Foundation
import HTTPTypes
import OpenAPIRuntime

/// A stand-in for the network: answers each request in turn from a list,
/// and keeps what was sent.
final class StubTransport: ClientTransport, @unchecked Sendable {
    enum Answer {
        /// A status, with a JSON body if given, and any other headers.
        case status(Int, json: String? = nil, headers: [String: String] = [:])
        /// Bytes of a type, with a 200.
        case bytes(Data, contentType: String)
        /// No answer: the request fails with this error.
        case failure(any Error)
    }

    struct Sent {
        let request: HTTPRequest
        let body: String?

        func header(_ name: String) -> String? {
            HTTPField.Name(name).flatMap { request.headerFields[$0] }
        }
    }

    private let lock = NSLock()
    private var answers: [Answer]
    private var sentSoFar: [Sent] = []

    init(_ answers: Answer...) {
        self.answers = answers
    }

    var sent: [Sent] { lock.withLock { sentSoFar } }

    func send(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var text: String?
        if let body {
            text = String(decoding: try await Data(collecting: body, upTo: 16 * 1024 * 1024), as: UTF8.self)
        }
        let answer: Answer = lock.withLock {
            sentSoFar.append(Sent(request: request, body: text))
            return answers.isEmpty ? .status(599) : answers.removeFirst()
        }
        switch answer {
        case let .status(code, json, headers):
            var response = HTTPResponse(status: .init(code: code))
            for (name, value) in headers {
                if let name = HTTPField.Name(name) { response.headerFields[name] = value }
            }
            guard let json else { return (response, nil) }
            response.headerFields[.contentType] = "application/json; charset=utf-8"
            return (response, HTTPBody(json))
        case let .bytes(data, contentType):
            var response = HTTPResponse(status: .ok)
            response.headerFields[.contentType] = contentType
            return (response, HTTPBody(data))
        case let .failure(error):
            throw error
        }
    }
}

/// An error answer in the API's shape.
func errorJSON(_ code: String, _ message: String, details: [(String, String)] = []) -> String {
    var error: [String: Any] = ["code": code, "message": message, "requestId": "r1"]
    if !details.isEmpty {
        error["details"] = details.map { ["path": $0.0, "rule": $0.1] }
    }
    let data = try! JSONSerialization.data(withJSONObject: ["error": error])
    return String(decoding: data, as: UTF8.self)
}

/// A site's setup as the API sends it, with a field from a newer API.
let sampleConfigJSON = #"""
{
  "version": 1,
  "site": {
    "displayName": "Example North",
    "timezone": "Australia/Brisbane",
    "layout": "LOGO_TEXT",
    "logoUrl": "/api/kiosk/logo?v=abc",
    "welcomeText": "Welcome",
    "buttonScreenText": "What brings you in?",
    "startButtonLabel": "Sign in",
    "themeMode": "DARK",
    "collectionNotice": "We keep your name to know who is on site.",
    "showSignOutButton": true,
    "wakeEnabled": true,
    "idleTimeoutSeconds": 30,
    "receptionPhone": null,
    "somethingNewer": "ignored"
  },
  "buttons": [],
  "departments": [{ "id": 1, "name": "Workshop" }],
  "theme": {
    "light": { "fgColor-accent": "#7a3e9d" },
    "dark": {}
  }
}
"""#
