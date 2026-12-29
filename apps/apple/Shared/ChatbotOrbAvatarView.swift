import SwiftUI

/// Les 3 états visuels de l'avatar Orbe (Style #43 — Ondulations & crêtes souples).
public enum ChatbotAvatarState: String, CaseIterable, Identifiable, Equatable, Sendable {
    case idle
    case thinking
    case speaking

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .idle: return "Veille"
        case .thinking: return "Réflexion"
        case .speaking: return "Réponse"
        }
    }
}

/// Avatar vectoriel 2D glossy (Style #43) 100 % natif SwiftUI (iOS 16+ & macOS 13+).
/// Rendu 60/120 FPS via `TimelineView(.animation)` + `Canvas` accéléré Metal (`.drawingGroup()`).
public struct ChatbotOrbAvatarView: View {
    public var state: ChatbotAvatarState
    public var size: CGFloat
    public var audioLevel: CGFloat
    public var isAnimating: Bool
    public var showOrbits: Bool

    @State private var transitionBump: CGFloat = 1.0

    public init(
        state: ChatbotAvatarState,
        size: CGFloat = 80,
        audioLevel: CGFloat = 0.5,
        isAnimating: Bool = true,
        showOrbits: Bool = false
    ) {
        self.state = state
        self.size = size
        self.audioLevel = audioLevel
        self.isAnimating = isAnimating
        self.showOrbits = showOrbits
    }

    public var body: some View {
        TimelineView(.animation(paused: !isAnimating)) { timeline in
            let t = isAnimating ? timeline.date.timeIntervalSinceReferenceDate : 0.0
            ChatbotOrbCanvas(
                time: t,
                size: size,
                wIdle: state == .idle ? 1.0 : 0.0,
                wThinking: state == .thinking ? 1.0 : 0.0,
                wSpeaking: state == .speaking ? 1.0 : 0.0,
                audioLevel: Double(min(max(audioLevel, 0.0), 1.0)),
                showOrbits: showOrbits
            )
            .animation(.spring(response: 0.45, dampingFraction: 0.75), value: state)
            .animation(.easeOut(duration: 0.14), value: audioLevel)
        }
        .scaleEffect(transitionBump)
        .drawingGroup()
        .frame(width: size, height: size)
        .modifier(OrbStateChangeModifier(state: state) {
            guard isAnimating else { return }
            withAnimation(.spring(response: 0.22, dampingFraction: 0.65)) {
                transitionBump = 1.05
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
                withAnimation(.spring(response: 0.45, dampingFraction: 0.75)) {
                    transitionBump = 1.0
                }
            }
        })
        .accessibilityLabel("Avatar Orbe — \(state.displayName)")
    }
}

private struct OrbStateChangeModifier: ViewModifier {
    var state: ChatbotAvatarState
    var action: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 17.0, macOS 14.0, *) {
            content.onChange(of: state) { _, _ in action() }
        } else {
            content.onChange(of: state) { _ in action() }
        }
    }
}

private struct ChatbotOrbCanvas: View, Animatable {
    var time: Double
    var size: CGFloat
    var wIdle: Double
    var wThinking: Double
    var wSpeaking: Double
    var audioLevel: Double
    var showOrbits: Bool

    var animatableData: AnimatablePair<AnimatablePair<Double, Double>, AnimatablePair<Double, Double>> {
        get {
            AnimatablePair(
                AnimatablePair(wIdle, wThinking),
                AnimatablePair(wSpeaking, audioLevel)
            )
        }
        set {
            wIdle = newValue.first.first
            wThinking = newValue.first.second
            wSpeaking = newValue.second.first
            audioLevel = newValue.second.second
        }
    }

    // Palette Style #43 — violet lavande éclatant glossy
    private static let lightCore   = Color(red: 216.0 / 255.0, green: 184.0 / 255.0, blue: 255.0 / 255.0) // #D8B8FF
    private static let mainBody    = Color(red: 157.0 / 255.0, green: 107.0 / 255.0, blue: 242.0 / 255.0) // #9D6BF2
    private static let deepShadow  = Color(red: 108.0 / 255.0, green:  56.0 / 255.0, blue: 201.0 / 255.0) // #6C38C9
    private static let outlineCol  = Color(red:  90.0 / 255.0, green:  40.0 / 255.0, blue: 176.0 / 255.0) // #5A28B0
    private static let bounceLight = Color(red: 232.0 / 255.0, green: 212.0 / 255.0, blue: 255.0 / 255.0)

    var body: some View {
        Canvas(opaque: false, colorMode: .linear, rendersAsynchronously: false) { ctx, canvasSize in
            let s = min(canvasSize.width, canvasSize.height)
            let cx = canvasSize.width * 0.5
            let cy = canvasSize.height * 0.5
            let baseR = s * 0.345
            let strokeW = max(1.0, s * 0.015)

            let idleW = max(0.0, wIdle)
            let thinkW = max(0.0, wThinking)
            let speakW = max(0.0, wSpeaking)
            let totalW = max(idleW + thinkW + speakW, 0.0001)
            let nIdle = idleW / totalW
            let nThink = thinkW / totalW
            let nSpeak = speakW / totalW

            let audio = min(max(audioLevel, 0.0), 1.0)
            let thinkRot = sin(time * 0.55) * 0.09 // flottement doux sans rotation rigide

            // 1. Effets externes (uniquement ondes concentriques sur .idle ; orbites optionnelles sur .thinking)
            if nIdle > 0.01 {
                drawIdleRipples(in: &ctx, cx: cx, cy: cy, baseR: baseR, size: s, weight: nIdle)
            }
            if nThink > 0.01 && showOrbits {
                drawThinkingOrbits(in: &ctx, cx: cx, cy: cy, baseR: baseR, size: s, rot: time * 1.4, weight: nThink)
            }

            // 2. Silhouette vectorielle morphée (ronde ↔ 12 piques souples effilées ↔ wavy)
            let contour = buildMorphedContour(
                cx: cx, cy: cy, baseR: baseR,
                nIdle: nIdle, nThink: nThink, nSpeak: nSpeak,
                thinkRot: thinkRot, audio: audio
            )

            // 3. Remplissage dégradé radial 2D glossy
            let grad = Gradient(stops: [
                .init(color: Self.lightCore, location: 0.0),
                .init(color: Self.mainBody, location: 0.54),
                .init(color: Self.deepShadow, location: 1.0)
            ])
            ctx.fill(
                contour,
                with: .radialGradient(
                    grad,
                    center: CGPoint(x: cx - baseR * 0.28, y: cy - baseR * 0.30),
                    startRadius: baseR * 0.04,
                    endRadius: baseR * 1.44
                )
            )

            // 4. Calques internes clippés à la silhouette
            ctx.drawLayer { layer in
                layer.clip(to: contour)

                // Croissant d'ombre cel-shaded bas-droite + fin filet de lumière réfléchie (Style #43)
                if (nIdle + nThink) > 0.01 {
                    drawCelShadowCrescent(in: &layer, cx: cx, cy: cy, baseR: baseR, weight: nIdle + nThink * 0.85)
                }

                // Piques souples en perspective sur la face avant + bourgeon central (.thinking)
                if nThink > 0.01 {
                    drawThinkingFrontSpikes(in: &layer, cx: cx, cy: cy, baseR: baseR, size: s, rot: thinkRot, weight: nThink)
                }

                // Strates de vagues sculptées + reflets de crête glossy (.speaking — Style #43)
                if nSpeak > 0.01 {
                    drawSpeakingSculptedWaves(in: &layer, cx: cx, cy: cy, baseR: baseR, size: s, audio: audio, weight: nSpeak)
                }

                // Reflets 2D glossy : croissant courbé haut-gauche + petit point secondaire
                drawGlossyHighlights(in: &layer, cx: cx, cy: cy, baseR: baseR, nIdle: nIdle, nThink: nThink, nSpeak: nSpeak)

                // Légère lueur de rebond interne sur le bord
                layer.stroke(contour, with: .color(Self.bounceLight.opacity(0.28)), lineWidth: max(1.0, baseR * 0.075))
            }

            // 5. Contour vectoriel net (#5A28B0)
            ctx.stroke(
                contour,
                with: .color(Self.outlineCol),
                style: StrokeStyle(lineWidth: strokeW, lineCap: .round, lineJoin: .round)
            )
        }
    }

    // MARK: - Silhouette morphée

    private func buildMorphedContour(
        cx: CGFloat, cy: CGFloat, baseR: CGFloat,
        nIdle: Double, nThink: Double, nSpeak: Double,
        thinkRot: Double, audio: Double
    ) -> Path {
        let samples = 180
        let spikeCount = 12.0
        let idleRadius = Double(baseR) * (1.0 + 0.035 * sin(time * 2.8)) // ±3.5% à 2.8 rad/s
        let speakAmp = Double(baseR) * 0.072 * (0.55 + 0.85 * audio)

        var points: [CGPoint] = []
        points.reserveCapacity(samples)

        for i in 0..<samples {
            let angle = (Double(i) / Double(samples)) * (.pi * 2.0)

            // 02 · 12 piques souples qui grandissent et rétrécissent en alternance organique
            var u = (angle - thinkRot).truncatingRemainder(dividingBy: .pi * 2.0)
            if u < 0 { u += .pi * 2.0 }
            let scaled = (u / (.pi * 2.0)) * spikeCount
            let spikeIndex = floor(scaled)
            let local = scaled - spikeIndex // [0, 1)
            let d = (local - 0.5) / 0.155
            let d2 = d * d
            let spikeProfile = 1.0 / (1.0 + d2 * d2 * 0.85 + d2 * 0.45)
            // Alternance prononcée : certaines piques grandissent pendant que d'autres rapetissent
            let wA = sin(time * 3.8 + spikeIndex * 1.75)
            let wB = cos(time * 2.3 - spikeIndex * 2.15)
            let spikePulse = max(0.0, min(1.0, 0.5 + 0.36 * wA + 0.16 * wB))
            let spikeHeight = Double(baseR) * (0.045 + 0.255 * spikePulse) * spikeProfile
            let thinkR = Double(baseR) * 0.90 + spikeHeight

            // 03 · Effet vague fluide et expressif sur la forme extérieure
            let w1 = sin(8.0 * angle + time * 4.8)
            let w2 = sin(5.0 * angle - time * 3.4)
            let w3 = cos(3.0 * angle + time * 2.6)
            let speakR = Double(baseR) + speakAmp * (0.52 * w1 + 0.30 * w2 + 0.18 * w3)

            let r = nIdle * idleRadius + nThink * thinkR + nSpeak * speakR
            points.append(CGPoint(
                x: cx + CGFloat(cos(angle) * r),
                y: cy + CGFloat(sin(angle) * r)
            ))
        }

        var path = Path()
        guard let last = points.last, let first = points.first else { return path }
        let startMid = CGPoint(x: (last.x + first.x) * 0.5, y: (last.y + first.y) * 0.5)
        path.move(to: startMid)
        for i in 0..<samples {
            let cur = points[i]
            let next = points[(i + 1) % samples]
            let mid = CGPoint(x: (cur.x + next.x) * 0.5, y: (cur.y + next.y) * 0.5)
            path.addQuadCurve(to: mid, control: cur)
        }
        path.closeSubpath()
        return path
    }

    // MARK: - Croissant d'ombre cel-shaded bas-droite (Style #43)

    private func drawCelShadowCrescent(
        in layer: inout GraphicsContext,
        cx: CGFloat, cy: CGFloat, baseR: CGFloat, weight: Double
    ) {
        // Disque décalé vers le haut-gauche soustrait du disque principal -> croissant d'ombre net bas-droite
        let outer = Path(ellipseIn: CGRect(x: cx - baseR * 1.05, y: cy - baseR * 1.05, width: baseR * 2.1, height: baseR * 2.1))
        let cutCenter = CGPoint(x: cx - baseR * 0.16, y: cy - baseR * 0.18)
        let cut = Path(ellipseIn: CGRect(x: cutCenter.x - baseR * 0.92, y: cutCenter.y - baseR * 0.92, width: baseR * 1.84, height: baseR * 1.84))

        var crescent = Path()
        crescent.addPath(outer)
        crescent.addPath(cut)
        layer.fill(
            crescent,
            with: .color(Self.deepShadow.opacity(0.36 * weight)),
            style: FillStyle(eoFill: true)
        )
    }

    // MARK: - État 1 : .idle (Ondes concentriques externes)

    private func drawIdleRipples(
        in ctx: inout GraphicsContext,
        cx: CGFloat, cy: CGFloat, baseR: CGFloat, size: CGFloat, weight: Double
    ) {
        let rippleCount = 3
        let lw = max(1.0, size * 0.012)
        for i in 0..<rippleCount {
            var p = (time * 0.40 + Double(i) / Double(rippleCount)).truncatingRemainder(dividingBy: 1.0)
            if p < 0 { p += 1.0 }
            let r = baseR * CGFloat(1.0 + 0.35 * p)
            let fadeIn = min(1.0, p / 0.08)
            let alpha = fadeIn * (1.0 - p) * 0.58 * weight
            let rect = CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)
            ctx.stroke(
                Path(ellipseIn: rect),
                with: .color(Self.mainBody.opacity(alpha)),
                lineWidth: lw
            )
        }
    }

    // MARK: - État 2 : .thinking (Arcs orbitaux directionnels + piques en perspective)

    private func drawThinkingOrbits(
        in ctx: inout GraphicsContext,
        cx: CGFloat, cy: CGFloat, baseR: CGFloat, size: CGFloat, rot: Double, weight: Double
    ) {
        let count = 4
        let r = baseR * 1.24
        let lw = max(1.0, size * 0.013)
        let span = 0.54

        for i in 0..<count {
            let start = rot * 1.1 + Double(i) * (.pi * 2.0 / Double(count)) - 1.15
            let end = start + span
            var arc = Path()
            arc.addArc(
                center: CGPoint(x: cx, y: cy),
                radius: r,
                startAngle: .radians(start),
                endAngle: .radians(end),
                clockwise: false
            )
            ctx.stroke(
                arc,
                with: .color(Self.mainBody.opacity(0.46 * weight)),
                style: StrokeStyle(lineWidth: lw, lineCap: .round)
            )
            // Petite pointe de flèche vectorielle en bout d'arc (fidèle à la planche Style #43)
            let tip = CGPoint(x: cx + CGFloat(cos(end)) * r, y: cy + CGFloat(sin(end)) * r)
            let tangent = end + .pi * 0.5
            let arrowLen = max(3.0, size * 0.032)
            var head = Path()
            let p1 = CGPoint(
                x: tip.x - CGFloat(cos(tangent - 0.55)) * arrowLen,
                y: tip.y - CGFloat(sin(tangent - 0.55)) * arrowLen
            )
            let p2 = CGPoint(
                x: tip.x - CGFloat(cos(tangent + 0.55)) * arrowLen,
                y: tip.y - CGFloat(sin(tangent + 0.55)) * arrowLen
            )
            head.move(to: p1)
            head.addLine(to: tip)
            head.addLine(to: p2)
            ctx.stroke(
                head,
                with: .color(Self.mainBody.opacity(0.46 * weight)),
                style: StrokeStyle(lineWidth: lw, lineCap: .round, lineJoin: .round)
            )
        }
    }

    private func drawThinkingFrontSpikes(
        in layer: inout GraphicsContext,
        cx: CGFloat, cy: CGFloat, baseR: CGFloat, size: CGFloat, rot: Double, weight: Double
    ) {
        let count = 6
        let ringDist = baseR * 0.50
        let lw = max(0.8, size * 0.011)

        // Couronne de 6 piques souples arrondies en perspective qui grandissent et rétrécissent en alternance
        for i in 0..<count {
            let a = rot + Double(i) * (.pi * 2.0 / Double(count)) - .pi * 0.5
            let fA = sin(time * 3.6 + Double(i) * 2.05 + 0.6)
            let fB = cos(time * 2.1 - Double(i) * 1.45)
            let pulse = max(0.0, min(1.0, 0.5 + 0.35 * fA + 0.17 * fB))
            let bx = cx + CGFloat(cos(a)) * ringDist
            let by = cy + CGFloat(sin(a)) * ringDist
            let len = baseR * CGFloat(0.095 + 0.195 * pulse)
            let baseW = baseR * CGFloat(0.115 + 0.04 * pulse)
            let tipR = baseR * CGFloat(0.036 + 0.020 * pulse)

            let nx = CGFloat(cos(a))
            let ny = CGFloat(sin(a))
            let px = -ny
            let py = nx

            let baseL = CGPoint(x: bx - px * baseW, y: by - py * baseW)
            let baseR_pt = CGPoint(x: bx + px * baseW, y: by + py * baseW)
            let tipCenter = CGPoint(x: bx + nx * (len - tipR), y: by + ny * (len - tipR))
            let tipL = CGPoint(x: tipCenter.x - px * tipR, y: tipCenter.y - py * tipR)
            let tipR_pt = CGPoint(x: tipCenter.x + px * tipR, y: tipCenter.y + py * tipR)
            let tipApex = CGPoint(x: bx + nx * (len + tipR * 0.35), y: by + ny * (len + tipR * 0.35))
            let cL = CGPoint(x: bx - px * (tipR * 1.15) + nx * (len * 0.42), y: by - py * (tipR * 1.15) + ny * (len * 0.42))
            let cR = CGPoint(x: bx + px * (tipR * 1.15) + nx * (len * 0.42), y: by + py * (tipR * 1.15) + ny * (len * 0.42))

            // Ombre portée douce sous la pique
            let dropRect = CGRect(x: bx - baseW * 0.85, y: by - baseW * 0.55 + baseR * 0.03, width: baseW * 1.7, height: baseW * 1.1)
            layer.fill(Path(ellipseIn: dropRect), with: .color(Self.deepShadow.opacity(0.24 * weight)))

            // Forme douce arrondie (base évasée -> flancs concaves -> bout rond)
            var spike = Path()
            spike.move(to: baseL)
            spike.addQuadCurve(to: tipL, control: cL)
            spike.addQuadCurve(to: tipR_pt, control: tipApex)
            spike.addQuadCurve(to: baseR_pt, control: cR)
            spike.closeSubpath()

            let sg = Gradient(colors: [Self.bounceLight.opacity(0.95 * weight), Self.mainBody.opacity(0.90 * weight)])
            layer.fill(
                spike,
                with: .linearGradient(sg, startPoint: tipApex, endPoint: CGPoint(x: bx, y: by))
            )

            // Contour doux uniquement sur les flancs + bout arrondi
            var flank = Path()
            flank.move(to: baseL)
            flank.addQuadCurve(to: tipL, control: cL)
            flank.addQuadCurve(to: tipR_pt, control: tipApex)
            flank.addQuadCurve(to: baseR_pt, control: cR)
            layer.stroke(
                flank,
                with: .color(Self.outlineCol.opacity(0.62 * weight)),
                style: StrokeStyle(lineWidth: lw, lineCap: .round, lineJoin: .round)
            )

            // Petit éclat blanc doux sur le bout arrondi
            let dotR = tipR * 0.55
            layer.fill(
                Path(ellipseIn: CGRect(x: tipCenter.x - dotR, y: tipCenter.y - dotR, width: dotR * 2, height: dotR * 2)),
                with: .color(Color.white.opacity(0.68 * weight))
            )
        }

        // Petit bourgeon central qui respire en déphasage
        let nubR = baseR * CGFloat(0.085 + 0.055 * (0.5 + 0.5 * sin(time * 3.4 + 2.1)))
        let nubShadow = CGRect(x: cx - nubR * 1.05, y: cy - nubR * 0.85, width: nubR * 2.25, height: nubR * 2.25)
        layer.fill(Path(ellipseIn: nubShadow), with: .color(Self.deepShadow.opacity(0.32 * weight)))
        let nubRect = CGRect(x: cx - nubR, y: cy - nubR, width: nubR * 2, height: nubR * 2)
        let ng = Gradient(colors: [Self.bounceLight.opacity(weight), Self.mainBody.opacity(weight)])
        layer.fill(
            Path(ellipseIn: nubRect),
            with: .radialGradient(ng, center: CGPoint(x: cx - nubR * 0.3, y: cy - nubR * 0.3), startRadius: 0, endRadius: nubR * 1.3)
        )
    }

    // MARK: - État 3 : .speaking (Style #43 — Ondes et crêtes souples + 4 coins ondulés)

    private func drawSpeakingSculptedWaves(
        in layer: inout GraphicsContext,
        cx: CGFloat, cy: CGFloat, baseR: CGFloat, size: CGFloat, audio: Double, weight: Double
    ) {
        let bandCount = 6
        let steps = 48
        let leftX = cx - baseR * 1.25
        let width = baseR * 2.50
        let ampScale = 0.55 + 0.70 * audio

        for b in 0..<bandCount {
            let frac = Double(b) / Double(bandCount - 1) // 0...1
            let yBase = cy + baseR * CGFloat(-0.68 + frac * 1.36)
            let bandH = baseR * 0.30
            let waveAmp = baseR * CGFloat(0.125 * ampScale)
            let speed = 5.5 + Double(b % 2) * 0.35 // ~5.5 rad/s dynamique
            let phase = time * speed + Double(b) * 0.45

            var crestPts: [CGPoint] = []
            crestPts.reserveCapacity(steps + 1)

            for i in 0...steps {
                let u = Double(i) / Double(steps)
                let x = leftX + CGFloat(u) * width
                // Ondulation harmonique régulière style ruban soyeux (#43)
                let y = yBase
                    + CGFloat(sin(u * .pi * 3.2 + phase)) * waveAmp
                    + CGFloat(cos(u * .pi * 1.6 - phase * 0.4)) * (waveAmp * 0.22)
                crestPts.append(CGPoint(x: x, y: y))
            }

            // 1. Ruban subtil et soyeux à l'intérieur ("un peu à l'intérieur")
            var ribbon = Path()
            ribbon.move(to: crestPts[0])
            for pt in crestPts.dropFirst() { ribbon.addLine(to: pt) }
            for pt in crestPts.reversed() { ribbon.addLine(to: CGPoint(x: pt.x, y: pt.y + bandH)) }
            ribbon.closeSubpath()

            let ridgeGrad = Gradient(stops: [
                .init(color: Self.bounceLight.opacity(0.46 * weight), location: 0.0),
                .init(color: Self.lightCore.opacity(0.34 * weight), location: 0.28),
                .init(color: Self.mainBody.opacity(0.24 * weight), location: 0.65),
                .init(color: Self.deepShadow.opacity(0.42 * weight), location: 1.0)
            ])
            layer.fill(
                ribbon,
                with: .linearGradient(
                    ridgeGrad,
                    startPoint: CGPoint(x: cx, y: yBase - waveAmp),
                    endPoint: CGPoint(x: cx, y: yBase + bandH + waveAmp)
                )
            )

            // 2. Fin reflet de crête doux
            var crestStroke = Path()
            crestStroke.move(to: crestPts[0])
            for pt in crestPts.dropFirst() { crestStroke.addLine(to: pt) }
            layer.stroke(
                crestStroke,
                with: .color(Color.white.opacity((0.40 - frac * 0.10) * weight)),
                style: StrokeStyle(lineWidth: max(0.9, size * 0.013), lineCap: .round, lineJoin: .round)
            )

            // 3. Discret éclat lumineux sur la crête gauche-centre
            var bestIdx = steps / 3
            var minY = CGFloat.greatestFiniteMagnitude
            for idx in (steps / 6)...(steps / 2) {
                if crestPts[idx].y < minY {
                    minY = crestPts[idx].y
                    bestIdx = idx
                }
            }
            let peak = crestPts[bestIdx]
            let glossW = baseR * 0.22
            let glossH = baseR * 0.06
            let glossRect = CGRect(x: peak.x - glossW * 0.5, y: peak.y - glossH * 0.25, width: glossW, height: glossH)
            layer.fill(Path(ellipseIn: glossRect), with: .color(Color.white.opacity(0.32 * weight)))
        }
    }

    // MARK: - Reflets 2D glossy obligatoires (croissant courbé + point secondaire)

    private func drawGlossyHighlights(
        in layer: inout GraphicsContext,
        cx: CGFloat, cy: CGFloat, baseR: CGFloat, nIdle: Double, nThink: Double, nSpeak: Double
    ) {
        let strength = nIdle * 0.68 + nThink * 0.58 + nSpeak * 0.44
        guard strength > 0.02 else { return }

        let shift = CGFloat(sin(time * 2.8) * 0.012 * nIdle) * baseR
        let outerR = baseR * 0.85
        let innerR = baseR * 0.67
        let aStart = -2.62
        let aEnd   = -1.78

        let pStart = CGPoint(x: cx + CGFloat(cos(aStart)) * outerR + shift, y: cy + CGFloat(sin(aStart)) * outerR + shift)
        let pEnd   = CGPoint(x: cx + CGFloat(cos(aEnd))   * outerR + shift, y: cy + CGFloat(sin(aEnd))   * outerR + shift)
        let midA = (aStart + aEnd) * 0.5
        let ctrlOuter = CGPoint(x: cx + CGFloat(cos(midA)) * (outerR * 1.08) + shift, y: cy + CGFloat(sin(midA)) * (outerR * 1.08) + shift)
        let ctrlInner = CGPoint(x: cx + CGFloat(cos(midA)) * (innerR * 1.01) + shift, y: cy + CGFloat(sin(midA)) * (innerR * 1.01) + shift)

        var crescent = Path()
        crescent.move(to: pStart)
        crescent.addQuadCurve(to: pEnd, control: ctrlOuter)
        crescent.addQuadCurve(to: pStart, control: ctrlInner)
        crescent.closeSubpath()
        layer.fill(crescent, with: .color(Color.white.opacity(strength)))

        // Petit ovale lumineux secondaire juste sous l'extrémité bas-gauche du croissant
        let dotA = -2.92
        let dotDist = baseR * 0.78
        let dotCenter = CGPoint(
            x: cx + CGFloat(cos(dotA)) * dotDist + shift,
            y: cy + CGFloat(sin(dotA)) * dotDist + shift
        )
        let dotW = baseR * 0.105
        let dotH = baseR * 0.17
        var dot = Path(ellipseIn: CGRect(x: -dotW * 0.5, y: -dotH * 0.5, width: dotW, height: dotH))
        dot = dot.applying(CGAffineTransform(rotationAngle: 0.18).translatedBy(x: 0, y: 0))
        dot = dot.applying(CGAffineTransform(translationX: dotCenter.x, y: dotCenter.y))
        layer.fill(dot, with: .color(Color.white.opacity(strength * 0.92)))
    }
}
