package com.iqrah.quran.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.iqrah.quran.dto.AyahDataDTO;
import com.iqrah.quran.entity.Ayah;
import com.iqrah.quran.entity.Surah;
import com.iqrah.quran.repository.AyahRepository;
import com.iqrah.quran.repository.SurahRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@Slf4j
@Service
@RequiredArgsConstructor
public class QuranImportService {

    private static final String QURAN_DIR = "quran/";
    private static final int SURAH_COUNT = 114;

    private final SurahRepository surahRepository;
    private final AyahRepository ayahRepository;
    private final ObjectMapper objectMapper;

    @Transactional
    public void importQuranIfMissing() throws Exception {

        if (ayahRepository.count() > 0) {
            log.info("Quran already imported, skipping");
            return;
        }

        Map<Integer, Surah> surahCache = new HashMap<>();
        List<Ayah> ayahBatch = new ArrayList<>();

        // quran/surah-NNN.json: one file per surah, each an array of alquran.cloud ayah responses
        List<JsonNode> nodes = new ArrayList<>();
        for (int surahNumber = 1; surahNumber <= SURAH_COUNT; surahNumber++) {
            String file = String.format("%ssurah-%03d.json", QURAN_DIR, surahNumber);
            try (InputStream inputStream = new ClassPathResource(file).getInputStream()) {
                objectMapper.readTree(inputStream).forEach(nodes::add);
            }
        }

        for (JsonNode node : nodes) {
            JsonNode dataNode = node.get("data");
            if (dataNode == null || dataNode.isNull()) continue;

            AyahDataDTO dto = objectMapper.treeToValue(dataNode, AyahDataDTO.class);

            // 1) get or create surah (cached)
            Integer surahId = dto.getSurah().getNumber();

            Surah surah = surahCache.computeIfAbsent(surahId, id ->
                    surahRepository.findById(id).orElseGet(() ->
                            surahRepository.save(
                                    Surah.builder()
                                            .id(dto.getSurah().getNumber())
                                            .name(dto.getSurah().getName())
                                            .englishName(dto.getSurah().getEnglishName())
                                            .englishNameTranslation(dto.getSurah().getEnglishNameTranslation())
                                            .numberOfAyahs(dto.getSurah().getNumberOfAyahs())
                                            .revelationType(dto.getSurah().getRevelationType())
                                            .build()
                            )
                    )
            );

            // 2) create ayah (no need existsById because DB is empty)
            Ayah ayah = Ayah.builder()
                    .id(dto.getNumber())
                    .text(dto.getText())
                    .numberInSurah(dto.getNumberInSurah())
                    .juz(dto.getJuz())
                    .manzil(dto.getManzil())
                    .page(dto.getPage())
                    .ruku(dto.getRuku())
                    .hizbQuarter(dto.getHizbQuarter())
                    .sajda(parseSajda(dto.getSajda()))
                    .surah(surah)
                    .build();

            ayahBatch.add(ayah);
        }

        ayahRepository.saveAll(ayahBatch);

        log.info("Quran import finished: {} ayahs", ayahRepository.count());
    }

    private boolean parseSajda(JsonNode sajdaNode) {
        if (sajdaNode == null || sajdaNode.isNull()) return false;

        // if it's boolean: true/false
        if (sajdaNode.isBoolean()) return sajdaNode.asBoolean();

        // if it's object: { obligatory: true/false, ... }
        if (sajdaNode.isObject()) {
            JsonNode obligatory = sajdaNode.get("obligatory");
            if (obligatory != null && obligatory.isBoolean()) {
                return obligatory.asBoolean();
            }
            return true; // object exists => sajda exists
        }

        return false;
    }
}
