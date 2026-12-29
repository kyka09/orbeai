import SwiftUI

/// Vue de test et de prévisualisation interactive pour `ChatbotOrbAvatarView` (iOS & macOS).
/// Affiche les 3 états côte à côte (en 88pt et 32pt) + un bac à sable interactif complet.
public struct ChatbotOrbPreviewView: View {
    @State private var selectedState: ChatbotAvatarState = .idle
    @State private var orbSize: CGFloat = 148
    @State private var audioLevel: CGFloat = 0.6
    @State private var isAnimating: Bool = true
    @State private var showOrbits: Bool = false
    @State private var simulateAudio: Bool = false

    private let lavender = Color(red: 157.0 / 255.0, green: 107.0 / 255.0, blue: 242.0 / 255.0)

    public init() {}

    public var body: some View {
        ScrollView {
            VStack(spacing: 26) {
                // 1. Les 3 états côte à côte
                VStack(spacing: 12) {
                    Text("Orbe — 3 états en continu")
                        .font(.system(.title3, design: .serif).weight(.medium))

                    HStack(spacing: 22) {
                        ForEach(ChatbotAvatarState.allCases) { item in
                            VStack(spacing: 10) {
                                ChatbotOrbAvatarView(
                                    state: item,
                                    size: 88,
                                    audioLevel: audioLevel,
                                    isAnimating: isAnimating,
                                    showOrbits: showOrbits
                                )
                                Text(item.displayName)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(selectedState == item ? lavender : .secondary)

                                // Vérification de la netteté vectorielle en icône 32pt
                                ChatbotOrbAvatarView(
                                    state: item,
                                    size: 32,
                                    audioLevel: audioLevel,
                                    isAnimating: isAnimating,
                                    showOrbits: showOrbits
                                )
                            }
                            .padding(.vertical, 12)
                            .padding(.horizontal, 10)
                            .frame(maxWidth: .infinity)
                            .background(
                                RoundedRectangle(cornerRadius: 18)
                                    .fill(selectedState == item ? lavender.opacity(0.10) : Color.secondary.opacity(0.06))
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 18)
                                    .stroke(selectedState == item ? lavender.opacity(0.45) : Color.clear, lineWidth: 1.2)
                            )
                            .onTapGesture {
                                withAnimation(.spring(response: 0.45, dampingFraction: 0.75)) {
                                    selectedState = item
                                }
                            }
                        }
                    }
                }

                Divider()

                // 2. Scène interactive de transition (32pt à 240pt)
                VStack(spacing: 18) {
                    TimelineView(.animation(paused: !simulateAudio)) { timeline in
                        let liveLevel: CGFloat = simulateAudio
                            ? CGFloat(0.25 + 0.70 * (0.5 + 0.5 * sin(timeline.date.timeIntervalSinceReferenceDate * 4.8)))
                            : audioLevel

                        ChatbotOrbAvatarView(
                            state: selectedState,
                            size: orbSize,
                            audioLevel: liveLevel,
                            isAnimating: isAnimating,
                            showOrbits: showOrbits
                        )
                    }
                    .frame(height: max(orbSize, 120))

                    Picker("État", selection: Binding(
                        get: { selectedState },
                        set: { next in
                            withAnimation(.spring(response: 0.45, dampingFraction: 0.75)) {
                                selectedState = next
                            }
                        }
                    )) {
                        ForEach(ChatbotAvatarState.allCases) { item in
                            Text(item.displayName).tag(item)
                        }
                    }
                    .pickerStyle(.segmented)

                    VStack(spacing: 12) {
                        HStack {
                            Text("Taille : \(Int(orbSize)) pt")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .frame(width: 96, alignment: .leading)
                            Slider(value: $orbSize, in: 32...240, step: 4)
                                .tint(lavender)
                        }

                        HStack {
                            Text("Audio : \(Int(audioLevel * 100))%")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .frame(width: 96, alignment: .leading)
                            Slider(value: $audioLevel, in: 0...1)
                                .tint(lavender)
                                .disabled(simulateAudio)
                        }

                        HStack(spacing: 16) {
                            Toggle("Animation", isOn: $isAnimating)
                            Toggle("Orbites", isOn: $showOrbits)
                            Toggle("Audio auto", isOn: $simulateAudio)
                        }
                        .font(.caption)
                        .tint(lavender)
                    }
                    .padding(16)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                }
            }
            .padding(22)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
    }
}

#if DEBUG
#Preview("Orbe — 3 états & interactif") {
    ChatbotOrbPreviewView()
        #if os(macOS)
        .frame(width: 560, height: 680)
        #endif
}
#endif
