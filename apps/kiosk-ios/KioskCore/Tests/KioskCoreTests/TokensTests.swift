import Testing
@testable import KioskCore

// The generated tokens (D120): packages/kiosk-tokens checks they match
// Primer; these check the app can rely on them.

@Test("Primer's light and dark themes give every colour token")
func everyColourInBothThemes() {
    for token in ColourToken.allCases {
        #expect(PrimerColours.light[token] != nil, "light \(token.rawValue)")
        #expect(PrimerColours.dark[token] != nil, "dark \(token.rawValue)")
    }
}

@Test("A token is named as the server's theme names it")
func tokensByCssName() {
    #expect(ColourToken(rawValue: "button-primary-bgColor-rest") == .buttonPrimaryBgColorRest)
    #expect(ColourToken(rawValue: "fgColor-nothing") == nil)
}

@Test("Nothing a visitor taps is smaller than the kiosk's minimum")
func targetsAreLargeEnough() {
    #expect(KioskSize.targetMin == 64)
    #expect(KioskSize.tileMinHeight >= KioskSize.targetMin)
    #expect(KioskType.caption.size >= 17)
    #expect(KioskType.body.size >= 22)
}
