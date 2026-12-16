import Foundation
import Testing
@testable import KioskCore

// The server's address (D119): https only, and plain http to this network
// only in development builds. Every address is invented.

@Test("An https address is kept as its origin", arguments: [
    ("https://reception.example.org", "https://reception.example.org"),
    ("  https://Reception.Example.org/  ", "https://reception.example.org"),
    ("https://reception.example.org:8443", "https://reception.example.org:8443"),
])
func httpsAddresses(text: String, url: String) throws {
    #expect(try ServerAddress(text).url.absoluteString == url)
}

@Test("Anything else isn't an address", arguments: [
    "", "reception.example.org", "https://", "https://reception.example.org/api",
    "https://reception.example.org/?a=1", "https://user@reception.example.org", "ftp://reception.example.org",
])
func notAddresses(text: String) {
    #expect(throws: ServerAddress.Problem.notAnAddress) { try ServerAddress(text) }
}

@Test("Plain http is refused, but for this network in development builds")
func plainHTTP() throws {
    #expect(throws: ServerAddress.Problem.notHTTPS) { try ServerAddress("http://reception.example.org") }
    #expect(throws: ServerAddress.Problem.notHTTPS) { try ServerAddress("http://192.168.1.20:3000") }
    #expect(try ServerAddress("http://192.168.1.20:3000", allowingLocalHTTP: true).url.absoluteString == "http://192.168.1.20:3000")
    #expect(throws: ServerAddress.Problem.notHTTPS) {
        try ServerAddress("http://reception.example.org", allowingLocalHTTP: true)
    }
}

@Test("This network: localhost, .local names and private IPv4")
func localHosts() {
    for host in ["localhost", "studio-mac.local", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.0.10", "127.0.0.1"] {
        #expect(ServerAddress.isLocal(host), "\(host)")
    }
    for host in ["example.org", "172.32.0.1", "8.8.8.8", "192.169.0.1", "10.0.0", "1.2.3.256"] {
        #expect(!ServerAddress.isLocal(host), "\(host)")
    }
}
