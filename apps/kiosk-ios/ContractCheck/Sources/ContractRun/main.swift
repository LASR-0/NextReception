// Checks the generated types against the JSON the API takes and gives
// (brief 3, lead 4): each example in Examples/ decodes to the value
// Check.swift builds, and that value encodes to JSON that decodes back to
// itself. check.sh runs it with the examples' folder.
import Foundation
import KioskAPI

let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)

// Whether the example in `file` is `expected`, saying which way.
func matches<T: Codable & Equatable>(_ file: String, _ expected: T) -> Bool {
    do {
        let data = try Data(contentsOf: folder.appendingPathComponent(file))
        let decoded = try JSONDecoder().decode(T.self, from: data)
        let encoded = try JSONEncoder().encode(expected)
        let roundTrip = try JSONDecoder().decode(T.self, from: encoded)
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
]
if case .json(let body) = Examples.signInInput.body {
    results.append(body == Examples.signInRequest)
}
exit(results.allSatisfy { $0 } ? 0 : 1)
