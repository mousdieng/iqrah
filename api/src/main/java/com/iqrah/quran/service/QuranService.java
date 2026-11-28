package com.iqrah.quran.service;

import com.iqrah.quran.dto.ReciterDTO;
import com.iqrah.quran.dto.*;
import com.iqrah.quran.entity.*;
import com.iqrah.quran.repository.*;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

@Service
@Transactional
@RequiredArgsConstructor
public class QuranService {

    private final AyahRepository ayahRepository;
    private final SurahRepository surahRepository;
    private final AudioService audioService;

    public Response<Ayah> getAya(Integer ayaNumber) {
        return ayahRepository.findById(ayaNumber)
                .map(ayah -> Response.ok("Ayah found", ayah))
                .orElseGet(() -> Response.fail(404, "Ayah not found"));
    }

    public Response<SurahDTO> getSurah(Integer surahNumber) {
        return surahRepository.findById(surahNumber)
                .map(surah -> {
                    Integer startPage = ayahRepository.findStartPageBySurahId(surahNumber);
                    Integer endPage = ayahRepository.findEndPageBySurahId(surahNumber);
                    return Response.ok("Surah found", SurahDTO.fromSurahEntity(surah, startPage, endPage));
                }).orElseGet(() -> Response.fail(404, "Surah not found"));
    }

    public Response<List<SurahDTO>> getAllSurah() {
        List<Surah> surahs = surahRepository.findAll();
        return surahs.isEmpty()
                ? Response.fail(404, "No surahs found")
                : Response.ok("All surahs", SurahDTO.fromSurahEntity(surahs));
    }

    public Response<List<Ayah>> getJuz(Integer juzNumber) {
        List<Ayah> juz = ayahRepository.findAyahsByJuz(juzNumber);
        return juz.isEmpty()
                ? Response.fail(404, "Juz not found")
                : Response.ok("Juz found", juz);
    }

    public Response<List<String>> getAllReciters() {
        List<String> reciters = audioService.getAllReciter();
        return reciters.isEmpty()
                ? Response.fail(404, "No reciters Found")
                : Response.ok("Reciters found", reciters);
    }

    public Response<List<ReciterDTO>> getReciterDetails() {
        List<ReciterDTO> reciters = audioService.getReciterDetails();
        return reciters.isEmpty()
                ? Response.fail(404, "No reciters Found")
                : Response.ok("Reciters found", reciters);
    }

    public Response<List<String>> getAllTranslators() {
        List<String> translators = audioService.getAllTranslator();
        return translators.isEmpty()
                ? Response.fail(404, "No translators Found")
                : Response.ok("Translators found", translators);
    }

    public Response<Ayah> getRandomAya() {
        return ayahRepository.findRandomAyah()
                .map(ayah -> Response.ok("Random ayah", ayah))
                .orElseGet(() -> Response.fail(404, "No ayah found"));
    }

    public Response<List<Ayah>> getAyasRange(Integer from, Integer to) {

        if (from == null || to == null || from > to) {
            return Response.fail(400, "Invalid range");
        }

        List<Ayah> ayas = ayahRepository.findByIdBetween(from, to);

        if (ayas.isEmpty()) {
            return Response.fail(404, "No ayahs found in this range");
        }

        return Response.ok("Ayahs found", ayas);
    }

    public Response<List<Ayah>> getPage(Integer pageNumber) {
        List<Ayah> page = ayahRepository.findAyahsByPage(pageNumber);
        return page.isEmpty()
                ? Response.fail(404, "Page not found")
                : Response.ok("Page found", page);
    }

    public Response<List<Ayah>> getPage(Integer surahNumber, Integer pageNumber) {
        List<Ayah> page = ayahRepository.findBySurah_IdAndPage(surahNumber, pageNumber);
        return page.isEmpty()
                ? Response.fail(404, "Page not found")
                : Response.ok("Page found", page);
    }
}
