// Checks the generated types against the JSON the API takes and gives
// (brief 3, lead 4): each example in Examples/ decodes to the value
// Check.swift builds, and that value encodes to JSON that decodes back to
// itself. check.sh runs it with the examples' folder.
import Foundation
import KioskAPI
import OpenAPIRuntime

let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)

// JSON as the generated client reads and writes it, with dates through
// the transcoder the app configures.
func decoder(_ transcoder: any DateTranscoder = Examples.dateTranscoder) -> JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom { decoder in
        try transcoder.decode(decoder.singleValueContainer().decode(String.self))
    }
    return decoder
}
func encoder() -> JSONEncoder {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .custom { date, encoder in
        var container = encoder.singleValueContainer()
        try container.encode(Examples.dateTranscoder.encode(date))
    }
    return encoder
}
func example(_ file: String) throws -> Data {
    try Data(contentsOf: folder.appendingPathComponent(file))
}

// Whether the example in `file` is `expected`, saying which way.
func matches<T: Codable & Equatable>(_ file: String, _ expected: T) -> Bool {
    do {
        let data = try example(file)
        let decoded = try decoder().decode(T.self, from: data)
        let encoded = try encoder().encode(expected)
        let roundTrip = try decoder().decode(T.self, from: encoded)
        guard decoded == expected, roundTrip == expected else {
            print("\(file): doesn't match what Check.swift builds")
            return false
        }
        print("\(file): matches")
        return true
    } catch {
        print("\(file): \(error)")
        return false
    }
}

var results = [
    matches("sign-in-request.json", Examples.signInRequest),
    matches("sign-in-response.json", Examples.signIn),
    matches("visitor-lookup-response.json", Examples.visitorLookup),
    matches("visitor-lookup-not-found.json", Examples.visitorNotFound),
    matches("returning-visitor-response.json", Examples.returningVisitor),
    matches("signed-in-response.json", Examples.signedIn),
    matches("sign-out-response.json", Examples.signOut),
]

// Dates with milliseconds (lead 4): read to the millisecond, written back
// with them, and refused by the default transcoder, so the app must set
// the one above.
do {
    let lookup = try decoder().decode(
        Components.Schemas.KioskVisitorLookup.self,
        from: example("visitor-lookup-response.json"))
    let date = lookup.visitor?.lastVisitAt ?? .distantPast
    let milliseconds = Int64((date.timeIntervalSince1970 * 1000).rounded())
    let written = try Examples.dateTranscoder.encode(date)
    let refused = (try? decoder(.iso8601).decode(
        Components.Schemas.KioskVisitorLookup.self,
        from: example("visitor-lookup-response.json"))) == nil
    let kept = milliseconds == Examples.lastVisitAtMilliseconds
        && written == "2026-11-12T03:04:05.678Z"
    print("Dates with milliseconds: \(kept ? "kept" : "not kept (\(written))")"
        + (refused ? ", and refused by the default transcoder" : ", but the default transcoder reads them too"))
    results.append(kept && refused)
} catch {
    print("Dates with milliseconds: \(error)")
    results.append(false)
}
if case .json(let body) = Examples.signInInput.body {
    results.append(body == Examples.signInRequest)
}
exit(results.allSatisfy { $0 } ? 0 : 1)
